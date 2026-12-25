# Narrative script format

A version 1 script is a JSON object with `version: 1`, a lowercase kebab-case `id`, an `entry` step ID, and a `steps` array. Step IDs are unique within the script. Branches name an existing step. Variable values are booleans, strings, or integers between −1,000,000 and 1,000,000. Comparisons use strict equality. An undefined variable takes the `no` branch.

| Operation | Fields beyond `id` and `op` | Behavior |
| --- | --- | --- |
| `say` | `speaker`, `text`, `next` | Wait for confirmation of a dialogue line. |
| `choose` | `prompt`, `options` with `id`, `label`, `next` | Wait for a valid option ID and jump to its target. |
| `if` | `variable`, `equals`, `yes`, `no` | Choose a branch from the current variable value. |
| `set` | `variable`, `value`, `next` | Set a story variable and emit a domain event. |
| `move` | `actor`, `to` with integer `x` and `y`, `next` | Request movement and record the actor position on confirmation. |
| `scene` | `scene`, `next` | Request a scene change and record the scene on confirmation. |
| `wait` | `event`, `next` | Resume when the matching named event arrives. |
| `battle` | `map`, `result`, `next` | Request a battle and write its victory or defeat result to the named variable. |
| `reward` | `reward`, `next` | Request an application-owned reward and resume after confirmation. |
| `jump` | `next` | Transfer to a step. |
| `end` | No additional fields | Finish the script. |

The core runner returns a serializable checkpoint and, when suspended, a typed request. The application gives each play or load session a new scope. Responses must match the request token and payload. A rejected response or exhausted execution budget leaves the last committed checkpoint and state intact. The original [Signal Bridge story](../assets/resources/data/relay-story.json) exercises every blocking operation.
