/**
 * Enterprise: the phone, as tools for the AI Pipeline's Android agents. An MCP server that runs
 * inside TestNova (Agent SDK, `type: 'sdk'`), one per stage attempt, on one phone and one app.
 *
 * What an agent can do: read the screen (its elements, or a screenshot), tap, type, swipe, press
 * Back/Home/Enter, rotate, wait, and start or close the project's own app. What it cannot do, by
 * construction: install, uninstall or clear an app, open another app, press Power or Lock, unlock
 * the phone, or see a password. Logins are typed from this project's .env by the tool itself
 * (android_type_login), so the value never passes through the AI or a log.
 *
 * The phone is locked to the stage for its whole length (projects/.device-locks), so a device check,
 * a test run or another project's stage cannot drive it at the same time.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize, sep } from 'node:path';
import { z } from 'zod';
import { connectDevice } from 'mobilewright';
import { adb, lockDevice, screenReady, unlockDevice } from './android.mjs';

const text = (s) => ({ content: [{ type: 'text', text: s }] });
const problem = (s) => ({ content: [{ type: 'text', text: s }], isError: true });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/** Hardware buttons an agent may press. Power and Lock are left out: TestNova never unlocks a phone. */
const BUTTONS = ['BACK', 'HOME', 'ENTER', 'APP_SWITCH', 'VOLUME_UP', 'VOLUME_DOWN', 'DPAD_UP', 'DPAD_DOWN', 'DPAD_LEFT', 'DPAD_RIGHT', 'DPAD_CENTER'];

/** `.env` key prefix of a role, as the framework's src/utils/project.ts makes it. */
const envPrefix = (key) => {
  const k = String(key ?? '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  return k ? `TEST_${k}_` : 'TEST_';
};
function readEnv(file) {
  const out = {};
  if (!existsSync(file)) return out;
  for (const raw of readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    let v = line.slice(eq + 1).trim();
    if (/^(['"`]).*\1$/.test(v) && v.length > 1) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    out[line.slice(0, eq).trim()] = v;
  }
  return out;
}

/** The visible elements worth naming, flattened, each with a number the other tools accept. */
function elementsOf(tree, packageName) {
  const out = [];
  const walk = (nodes) => {
    for (const n of nodes ?? []) {
      const b = n.bounds ?? { x: 0, y: 0, width: 0, height: 0 };
      const named = n.text || n.label || n.value || n.placeholder;
      const clickable = Boolean(n.raw?.clickable);
      const editable = /EditText|TextField|SearchView/i.test(n.type ?? '');
      if (n.isVisible !== false && b.width > 0 && b.height > 0 && (named || clickable || editable)) out.push(n);
      walk(n.children);
    }
  };
  walk(tree);
  const short = (id) => (id ? String(id).replace(new RegExp(`^${packageName.replace(/\./g, '\\.')}:id/`), '').replace(/^android:id\//, 'android:') : '');
  return out.slice(0, 200).map((n, i) => {
    const b = n.bounds;
    const secret = Boolean(n.raw?.password) || /password/i.test(`${n.identifier ?? ''} ${n.label ?? ''} ${n.placeholder ?? ''}`);
    const kind = String(n.type ?? '').split('.').pop();
    const words = [n.text, n.label && n.label !== n.text ? n.label : null].filter(Boolean).map((w) => (secret && w === n.text ? '••••' : w));
    const flags = [n.isEnabled === false && 'disabled', n.isChecked && 'checked', n.isSelected && 'selected', n.isFocused && 'focused', n.raw?.clickable && 'clickable'].filter(Boolean);
    return {
      ref: i + 1,
      node: n,
      line: `[${i + 1}] ${kind}${words.length ? ` "${words.join('" / "')}"` : ''}${n.placeholder ? ` placeholder="${n.placeholder}"` : ''}${n.identifier ? ` id=${short(n.identifier)}` : ''}${n.value && n.value !== n.text && !secret ? ` value="${n.value}"` : ''} @(${Math.round(b.x + b.width / 2)},${Math.round(b.y + b.height / 2)})${flags.length ? ` [${flags.join(', ')}]` : ''}`,
    };
  });
}

/**
 * A phone session for one stage. `ws`: the project's workspace (evidence is saved inside its qa/;
 * logins are read from its .env). Connects on the first tool call; `close()` frees the phone.
 */
export async function androidSession({ pid, ws, deviceId, deviceName, packageName, activity, roles = [] }) {
  const { createSdkMcpServer, tool } = await import('@anthropic-ai/claude-agent-sdk');
  const holder = lockDevice(deviceId, pid);
  if (holder) throw Object.assign(new Error(`${deviceName} is busy (a device check, a test run or another stage${holder.project && holder.project !== pid ? ' of another project' : ''} is using it). Wait for it to finish, then retry the stage.`), { status: 409 });
  let device = null;
  let last = [];
  let closed = false;

  const connect = async () => {
    if (closed) throw new Error('The phone session has ended.');
    if (!device) device = await connectDevice({ platform: 'android', deviceId, deviceType: 'real', timeout: 60_000, appLaunchTimeout: 30_000, actionTimeout: 15_000 });
    return device;
  };
  /** Refuse to act on a locked phone: the agent would tap the lock screen and read it as the app. */
  const unlocked = async () => {
    const s = await screenReady(deviceId);
    if (!s.awake || s.locked) throw new Error(`The phone is ${s.locked ? 'locked' : 'asleep'}. TestNova never unlocks it. Record the remaining work as Blocked ("phone locked") and finish the stage; the user unlocks the phone and resumes it.`);
  };
  const foreground = async (d) => {
    try {
      return (await d.getForegroundApp())?.bundleId ?? null;
    } catch {
      return null;
    }
  };
  const resolvePoint = (args) => {
    if (args.ref != null) {
      const e = last.find((x) => x.ref === args.ref);
      if (!e) throw new Error(`No element [${args.ref}] in the last android_screen result. Call android_screen again: the numbers change with every screen.`);
      const b = e.node.bounds;
      return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2), what: e.line };
    }
    if (args.x != null && args.y != null) return { x: Math.round(args.x), y: Math.round(args.y), what: `(${args.x},${args.y})` };
    throw new Error('Give "ref" (a number from android_screen) or both "x" and "y".');
  };
  const guarded = (fn) => async (args) => {
    try {
      return await fn(args ?? {});
    } catch (e) {
      return problem(String(e.message ?? e).split('\n')[0].slice(0, 500));
    }
  };
  const readScreen = async () => {
    const d = await connect();
    const tree = await d.screen.viewTree();
    last = elementsOf(tree, packageName);
    const front = await foreground(d);
    const note = front && front !== packageName ? `\nNOTE: the app in front is ${front}, not ${packageName}. Use android_launch_app to bring the app under test back, or android_press BACK.` : '';
    return `App in front: ${front ?? 'unknown'}${note}\n${last.length ? last.map((e) => e.line).join('\n') : '(no visible elements: the screen may be loading, a game/canvas view, or a WebView without accessibility)'}`;
  };

  const tools = [
    tool('android_screen', 'Read the phone screen: the app in front and its visible elements, each numbered [n] with type, text/label, resource id (id=), centre point and state. Use it before every action; the numbers are valid until the screen changes. Prefer it to screenshots for finding elements.', {}, guarded(async () => {
      await unlocked();
      return text(await readScreen());
    }), { annotations: { readOnlyHint: true } }),

    tool('android_screenshot', 'Take a screenshot of the phone screen. Returns the image. With save_as (a path inside qa/, ending in .png, e.g. "qa/04-exploratory/evidence/login/TC-LOGIN-003_error.png") the full-resolution image is also saved there as evidence.', { save_as: z.string().optional() }, guarded(async ({ save_as }) => {
      await unlocked();
      const d = await connect();
      let saved = '';
      if (save_as) {
        const rel = normalize(String(save_as)).split(sep).join('/');
        if (!/^qa\/[\w./ ()-]+\.png$/i.test(rel) || rel.includes('..')) throw new Error('save_as must be a path inside qa/ ending in .png, without "..".');
        mkdirSync(dirname(join(ws, rel)), { recursive: true });
        writeFileSync(join(ws, rel), await d.screen.screenshot());
        saved = `Saved ${rel}. `;
      }
      const small = await d.screen.screenshot({ format: 'jpeg', quality: 60, scale: 0.5 });
      return { content: [{ type: 'image', data: small.toString('base64'), mimeType: 'image/jpeg' }, { type: 'text', text: `${saved}Screenshot at half size (tap coordinates are full size: multiply by 2).` }] };
    }), { annotations: { readOnlyHint: true } }),

    tool('android_tap', 'Tap an element by its number from android_screen ("ref"), or a point ("x","y" in full-size screen pixels). kind: "tap" (default), "double" or "long".', { ref: z.number().int().optional(), x: z.number().optional(), y: z.number().optional(), kind: z.enum(['tap', 'double', 'long']).optional() }, guarded(async (args) => {
      await unlocked();
      const d = await connect();
      const p = resolvePoint(args);
      if (args.kind === 'double') await d.screen.doubleTap(p.x, p.y);
      else if (args.kind === 'long') await d.screen.longPress(p.x, p.y, 1000);
      else await d.screen.tap(p.x, p.y);
      await pause(700);
      return text(`${args.kind ?? 'tap'} on ${p.what}. Call android_screen to see the result.`);
    })),

    tool('android_type', 'Type text into a field: taps the field "ref" first when given (else types into the focused field). clear: select-all and delete the field\'s text first. submit: press Enter afterwards. Never use it for a password: use android_type_login.', { text: z.string(), ref: z.number().int().optional(), clear: z.boolean().optional(), submit: z.boolean().optional() }, guarded(async (args) => {
      await unlocked();
      const d = await connect();
      if (args.ref != null) {
        const p = resolvePoint({ ref: args.ref });
        await d.screen.tap(p.x, p.y);
        await pause(400);
        if (args.clear) {
          const e = last.find((x) => x.ref === args.ref);
          const n = Math.min(200, String(e?.node.text ?? e?.node.value ?? '').length + 5);
          // to the end of the field, then delete backwards (Android's delete key is not a Mobilewright button)
          await adb(deviceId, ['shell', 'input', 'keyevent', 'KEYCODE_MOVE_END', ...Array(n).fill('KEYCODE_DEL')], 30_000);
        }
      }
      await d.driver.typeText(args.text);
      if (args.submit) await d.screen.pressButton('ENTER');
      await pause(400);
      return text(`Typed ${args.text.length} characters${args.submit ? ' and pressed Enter' : ''}.`);
    })),

    tool('android_type_login', 'Type a test login from this project\'s .env into a field, without the value ever being shown: field "username" or "password" of a role (role: its name as in the project roles; omit for the default role). Taps the field "ref" first when given. Reports only whether a value was typed.', { field: z.enum(['username', 'password']), role: z.string().optional(), ref: z.number().int().optional(), submit: z.boolean().optional() }, guarded(async (args) => {
      await unlocked();
      const role = args.role ? roles.find((r) => r.name.toLowerCase() === args.role.toLowerCase() || (r.key ?? '').toLowerCase() === args.role.toLowerCase()) : roles[0];
      if (args.role && !role) throw new Error(`No role "${args.role}". Roles: ${roles.map((r) => r.name).join(', ')}.`);
      const name = `${envPrefix(role?.key ?? '')}${args.field.toUpperCase()}`;
      const value = readEnv(join(ws, '.env'))[name];
      if (!value) throw new Error(`No ${args.field} saved for role "${role?.name ?? 'Default'}" (${name}). Record the steps that need it as Blocked ("no login saved for ${role?.name ?? 'Default'}").`);
      const d = await connect();
      if (args.ref != null) {
        const p = resolvePoint({ ref: args.ref });
        await d.screen.tap(p.x, p.y);
        await pause(400);
      }
      await d.driver.typeText(value);
      if (args.submit) await d.screen.pressButton('ENTER');
      await pause(400);
      return text(`Typed the ${args.field} of role "${role?.name ?? 'Default'}" (${name}).${args.submit ? ' Pressed Enter.' : ''}`);
    })),

    tool('android_swipe', 'Swipe the screen: direction "up" (scrolls content down), "down", "left" or "right". Optional start point (x,y, full-size pixels) and distance in pixels.', { direction: z.enum(['up', 'down', 'left', 'right']), x: z.number().optional(), y: z.number().optional(), distance: z.number().optional() }, guarded(async (args) => {
      await unlocked();
      const d = await connect();
      await d.screen.swipe(args.direction, { ...(args.x != null ? { startX: args.x } : {}), ...(args.y != null ? { startY: args.y } : {}), ...(args.distance ? { distance: args.distance } : {}) });
      await pause(600);
      return text(`Swiped ${args.direction}.`);
    })),

    tool('android_press', `Press a phone button: ${BUTTONS.join(', ')}. BACK is the Android back button; HOME and APP_SWITCH leave the app (use android_launch_app to return).`, { button: z.enum(BUTTONS) }, guarded(async ({ button }) => {
      await unlocked();
      const d = await connect();
      await d.screen.pressButton(button);
      await pause(700);
      return text(`Pressed ${button}.`);
    })),

    tool('android_launch_app', `Bring the app under test (${packageName}) to the front. restart: close it first, so it starts from its launch screen (its data is kept).`, { restart: z.boolean().optional() }, guarded(async ({ restart }) => {
      await unlocked();
      const d = await connect();
      if (restart) await d.terminateApp(packageName).catch(() => {});
      await d.launchApp(packageName, activity ? { activity } : undefined);
      await pause(2500);
      const front = await foreground(d);
      return text(front === packageName ? `${packageName} is in front.` : `Launched, but ${front ?? 'another app'} is in front.`);
    })),

    tool('android_close_app', `Close (force-stop) the app under test (${packageName}). Its data is kept. Use it to test a cold start, or a resume of state.`, {}, guarded(async () => {
      const d = await connect();
      await d.terminateApp(packageName);
      return text(`${packageName} closed.`);
    })),

    tool('android_rotate', 'Rotate the screen to "portrait" or "landscape". Put it back to portrait when done.', { orientation: z.enum(['portrait', 'landscape']) }, guarded(async ({ orientation }) => {
      await unlocked();
      const d = await connect();
      await d.setOrientation(orientation);
      await pause(1200);
      return text(`Orientation is ${orientation}.`);
    })),

    tool('android_wait', 'Wait 1 to 10 seconds, for a screen that is loading.', { seconds: z.number().min(1).max(10) }, guarded(async ({ seconds }) => {
      await pause(seconds * 1000);
      return text(`Waited ${seconds} s.`);
    }), { annotations: { readOnlyHint: true } }),

    tool('android_device', 'The phone and app under test: model, Android version, screen size, app package and orientation.', {}, guarded(async () => {
      const d = await connect();
      const size = await d.screenSize();
      return text(`Phone ${deviceName} (${deviceId}); screen ${size.width}×${size.height}; orientation ${await d.getOrientation().catch(() => 'unknown')}; app under test ${packageName}.`);
    }), { annotations: { readOnlyHint: true } }),
  ];

  const server = createSdkMcpServer({
    name: 'android',
    version: '1.0.0',
    instructions: `The physical Android phone ${deviceName}, with the app under test ${packageName}. Read the screen with android_screen before acting; act by element number. Logins: android_type_login only.`,
    tools,
  });
  return {
    server,
    toolNames: tools.map((t) => `mcp__android__${t.name}`),
    /** The tools by name, for calling a handler directly (TestNova's own tests). */
    call: (name, args = {}) => tools.find((t) => t.name === name).handler(args, {}),
    async close() {
      if (closed) return;
      closed = true;
      try {
        if (device) {
          await device.setOrientation('portrait').catch(() => {});
          await device.close().catch(() => {});
        }
      } finally {
        unlockDevice(deviceId);
      }
    },
  };
}
