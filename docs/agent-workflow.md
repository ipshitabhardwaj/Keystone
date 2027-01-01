# Agent workflow: who does what

Who performs each step:

- **Model**: the configured AI model chooses. Without a key, `src/server/scripted.ts` chooses
  instead, and it is **not AI**.
- **Code**: fixed program logic. Same input, same result.
- **Person**: nothing happens without this click.
- **Organisation**: decided or published on that organisation's own origin.

## Reading a typed goal

| # | Step | Who |
| --- | --- | --- |
| 1 | Is there any scenario whose policies cover this goal? (`server/coverage.ts`, word matching) | Code |
| 2 | Turn the sentence into listed facts (`/api/goal`) | Model; word patterns without a key |
| 3 | Hold that reading to the words actually written; disagreement returns a question (`server/integrity.ts`) | Code |
| 4 | "Yes, that is my goal" | Person |

## Investigating

| # | Step | Who |
| --- | --- | --- |
| 5 | Check the goal, selected options and answers again (`/api/investigation`) | Code (server) |
| 6 | Load the organisation addresses from Keystone's own manifest and agent network | Code, from a **fixed list** |
| 7 | List whom to ask next (`READ_NEXT`), from each organisation's subject area and the rules read so far (`core/solver.ts`) | Code |
| 8 | Call the planner tool, then the listed organisations | Model, instructed to follow the list |
| 9 | Ask once more, by name, for any listed organisation the model skipped | Code |
| 10 | Allow contact with each origin | Person |
| 11 | Fetch that origin's manifest and agent network | Code (OAW runtime) |
| 12 | The organisation's agent calls `get_rules` | Model |
| 13 | Return the rules and permits | Organisation |
| 14 | Validate the document; its origin, not its content, says whose it is | Code |
| 15 | Call the goal analyst, which runs the solver | Model calls; code computes |
| 16 | Write up to three sentences about what was consulted | Model; shown as deciding nothing |
| 17 | Verdict, repair paths, the next question worth answering, unsettled rules | Code only |

## Asking for a permit

| # | Step | Who |
| --- | --- | --- |
| 18 | Choose "Request" for one permit | Person |
| 19 | Route the request to the owning organisation's agent | Model; scripted without a key |
| 20 | "Confirm actions" in a window on the organisation's origin | Person |
| 21 | Store it as `pending` | Organisation |
| 22 | Approve or reject, signed in on that origin | Organisation staff |
| 23 | On the next check, mark decisions made about different terms as out of date | Organisation code |

No model tool and no Keystone endpoint can approve a request or change a rule.

## What this does not demonstrate

- **Not autonomous discovery.** Keystone does not search for organisations. The six addresses are
  written into its manifest, and each one's subject area is written into the scenario, not
  published by the organisation. What varies with the goal and the rules is *which of the six*
  are asked, and code decides that.
- **The model does not plan.** It carries out a list that code produced. It can choose call order,
  skip or add calls, and write the summary.
- **The model does not see the person's sentence** during the investigation. It receives the goal's
  label. The sentence reaches a model only at step 2.
- **Missing information and unclear rules** are found by the solver, not by the model.
- **Organisation agents are not run by the organisations.** The OAW runtime runs them in the
  visitor's browser, on Keystone's model. The organisation controls its rules, its records and
  its decisions, not the model's words.
