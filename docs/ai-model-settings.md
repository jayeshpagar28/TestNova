# Claude model and effort settings

**Settings → AI Model Configuration** chooses the Claude model and effort level the AI Pipeline's agents run on. One setting covers every project in a TestNova installation, on both plans. Only the PC hosting TestNova can change it.

## Choices

| Model | ID |
|---|---|
| Fable 5.2 | `claude-fable-5-2` |
| Opus 5.5 | `claude-opus-5-5` |
| Sonnet 5.5 | `claude-sonnet-5-5` |
| Haiku 5.5 | `claude-haiku-5-5` |

| Effort | Value sent |
|---|---|
| Low | `low` |
| Medium | `medium` |
| High | `high` |
| Extra High | `xhigh` |
| Max | `max` |

The list lives in `dashboard/server/ai-config.mjs`. To add or change a model, edit it there.

## Behaviour

- **Until it is first saved**, each agent uses the `model` and `effort` in its own definition (`.claude/agents/*.md`), as before.
- **Once saved**, the chosen model and effort replace those for every agent. There is no option yet to go back to the agents' own; delete `projects/ai-settings.json` to do that.
- Adaptive thinking and token limits are set by the Claude Agent SDK for each model.
- Prompts, agent files, stages and their order are unchanged.
- Regressions and module runs execute test scripts and use no model.

## Executions

Each pipeline execution takes a snapshot when it starts: execution ID (`PL-…`), provider, model, effort, plan and time. It does not change while the pipeline is running.

After a stage fails or the pipeline stops, save a different setting and press **Retry** or **Continue pipeline**. The run carries on from the unfinished stage on the new setting, and stages already passed are not run again. This begins a new execution record that names the one it continues; the passed stages stay recorded against the model that ran them. The same applies to a review approval.

**Restart** runs every stage again.

The unfinished stage resumes from its checkpoint and saved session, so finished tasks are not repeated. The new model still has to read that session, which uses tokens.

A run that started before this feature has no snapshot. Retrying or continuing it creates one from the current setting; the earlier stages stay unrecorded.

Records are kept per project in `data/ai-executions/<id>.json`, with what each stage was asked to run on and the model the session reported. The AI Pipeline page lists them. The QA report (page, PDF, Excel) shows the model and effort behind stages 1–7, or "Not recorded". Reports of a single script execution do not show it.

## Limits

- Whether your Claude account can use a given model is only known when a stage runs; the stage then fails with the API's message.
- A higher effort takes longer, and a stage is still limited to `TESTNOVA_STAGE_TIMEOUT_MIN` (90 minutes).
- The `claude` command-line fallback now passes effort as `--effort`. Before, it used a settings file, which ignores `max`.
