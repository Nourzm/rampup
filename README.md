# RampUp: adaptive onboarding on your team's own context

**Codegeist 2026 · Apps for Software Teams · Rovo agents, Atlassian MCP**

A new engineer joins your team. The usual onboarding is "read these 40 Confluence pages".
RampUp works out what they **already know** in about half the questions of a fixed quiz, then gives
them a reading path through **your** Confluence pages and Jira work, and shows the team lead a live
knowledge map of the whole team.

| | |
|---|---|
| **RampUp Builder** (Rovo agent, team leads) | Reads a Confluence space plus a Jira project and builds a multiple-choice question bank, one topic at a time |
| **RampUp Coach** (Rovo agent, new hires) | Runs an adaptive quiz, grades on the server, shows the knowledge map, creates Jira learning tasks for the gaps |
| **RampUp onboarding** (Confluence space page) | Team-lead dashboard: mastery per topic, a team chart, per-person results |
| **RampUp MCP** (`rovo:mcp`) | The same quiz tools for any MCP-compatible agent |

---

## Why it is different: active learning, not a prompt wrapper

The language model writes and explains the questions. A small Bayesian engine (`src/engine.js`,
plain JavaScript, no paid LLM calls) decides **which question to ask next**:

- Each topic's mastery *m* ∈ [0, 1] has a posterior on a 101-point grid (starting uniform).
- Response model for 4-option questions: `P(correct | m, d) = 0.25 + 0.75 · σ(10 · (m − d))`,
  where *d* is one of five difficulty levels (0.15 … 0.85).
- **Next question** = the one with the largest expected drop in the variance of its topic's posterior.
- **Stop a topic** as soon as the knowledge map's decision for it is made: after at least 3 answers,
  the posterior is **90% sure whether the topic is a gap** (mastery below 50%), either way. A topic
  also stops once its estimate is precise (std < 0.12). The quiz ends when every topic has stopped,
  or after 30 questions. The Coach shows this as it goes ("Question 7 · 30 questions in the bank ·
  2 of 3 topics already settled") and ends with "Finished after 14 of 30 questions".

### Measured result: half the questions, same answer (simulation, `sim/stopping.mjs`)

2,000 simulated new hires on a bank the size of our demo (3 topics × 10 questions, 5 difficulty levels).
"Gap calls right" = how often the knowledge map's gap / no-gap call per topic matches the truth:

| Stopping rule | Questions asked (avg) | Gap calls right |
|---|---|---|
| Full fixed quiz (ask all 30) | 30 | 88.6% |
| Stop when the estimate is precise (std < 0.12) | 23.7 | 88.9% |
| **RampUp: stop when the gap decision is made** | **15.7 (48% fewer)** | **88.5%** |
| Same rule, questions in random order | 18.0 | 87.0% |

With 4 topics × 10 questions the result is the same: 20.9 of 40 questions (48% fewer), 88.5% vs
89.0%. Run it: `node sim/stopping.mjs` (or `node sim/stopping.mjs 2000 4 10`).

### Accuracy per question asked (simulation, `sim/curve.mjs`)

A second view, with no stopping rule at all: how precise the mastery *percentage* is after k
questions. 400 simulated learners, 4 topics × 10 questions, 5 difficulty levels:

| | Questions needed for the same accuracy |
|---|---|
| Full fixed quiz | 40 |
| **RampUp (adaptive)** | **26 (35% fewer)** |
| Same bank, random order | adaptive needs **39–44% fewer** at matched accuracy |

Run it yourself: `node sim/curve.mjs 400 4 10 5`.
We report the comparison at matched accuracy on purpose. Counting the questions asked before an
arbitrary cap would overstate the gain.

### The question bank learns from the team (online item calibration)

Rovo labels each question's difficulty when it writes it, and that label is a guess. RampUp treats
each question's difficulty as unknown too, and learns it from the team's answers:

- Each question has a difficulty posterior on a 51-point grid, with a prior centred on Rovo's label (sd 0.15).
- Every answer multiplies in `P(answer | d) = Σ_m P(m) · P(answer | m, d)`, where `P(m)` is that
  learner's topic posterior *just before* the answer, so no answer is counted twice. This is an
  online, approximate form of IRT item calibration.
- The quiz picks questions and scores mastery with the **learned** difficulty.
- A person teaches the bank about a question only once, so a retake after seeing the answers
  can't make questions look easier. Rebuilding the bank (`replace`) starts the learning over.
- The dashboard's **Question calibration** table shows Rovo's label next to the learned difficulty
  and flags questions that are much harder or easier than labelled. A question that's far harder
  than labelled is often unclear or has a wrong answer key.

Simulation (`sim/calibration.mjs`, 30 runs × 100 new hires, 4 topics × 10 questions, labels off by
Gaussian noise):

| Label noise (sd) | Difficulty error, labels only | after 20 hires | after 50 hires | after 100 hires | Mastery error for hires 61–100: labels → calibrated (true difficulties) |
|---|---|---|---|---|---|
| 0.15 | 0.110 | 0.085 (−23%) | 0.070 (−36%) | 0.057 (−48%) | 0.128 → **0.122** (0.121) |
| 0.25 | 0.167 | 0.114 (−32%) | 0.086 (−48%) | 0.066 (−61%) | 0.145 → **0.124** (0.121) |

Calibration closes 80–89% of the gap between trusting Rovo's labels and knowing the true
difficulties. The gain is small for the first ~10 hires, as expected, and grows with every answer.
(Since the quiz stops early, each hire answers about 20 questions, so the bank learns a little
more slowly per hire than it would from full-length quizzes.)
Run it: `node sim/calibration.mjs 30 100 4 10 0.15`.

---

## Architecture

![RampUp architecture](docs/architecture.png)

<details><summary>Same diagram as Mermaid</summary>

```mermaid
flowchart LR
  subgraph Rovo
    B[RampUp Builder<br/>team lead]
    C[RampUp Coach<br/>new hire]
    M[RampUp MCP<br/>external agents]
  end
  subgraph Forge functions
    LS[list-onboarding-sources]
    RQ[register-questions]
    SQ[start-quiz]
    SA[submit-answer]
    KM[get-knowledge-map]
    LT[create-learning-tasks]
    DR[dashboard resolver]
  end
  E[(engine.js<br/>Bayesian active learning)]
  S[(Forge KVS<br/>banks · sessions · calibration)]
  CF[Confluence REST<br/>pages · permission check]
  JR[Jira REST<br/>search · create issue]
  UI[Confluence space page<br/>UI Kit dashboard]

  B --> LS & RQ
  C --> SQ & SA & KM & LT
  M --> SQ & SA & KM
  LS --> CF & JR
  RQ --> CF
  SQ & SA & KM --> E
  RQ & SQ & SA & KM & LT --> S
  LT --> JR
  UI --> DR --> CF & S & E
```
</details>

- **Runs on Atlassian**: everything runs on Forge (functions, KVS, UI Kit), with no external
  servers and no egress. Forge reports the app as eligible for the *Runs on Atlassian* program.
- **One app, two products**: Confluence is required and Jira is optional (`app.compatibility`).

## Security and privacy model

| Rule | How it's enforced |
|---|---|
| The person taking a quiz never sees its answers | Correct answers stay in Forge storage. Actions return questions and options only, and the answer is revealed only after the user has answered. |
| Only team leads can build a quiz (building shows every answer) | `register-questions` and `list-onboarding-sources` ask Confluence `POST /wiki/rest/api/content/{homepageId}/permission/check` (`operation: update`) **as the user**. Only people who can edit the space pass. |
| Only team leads see everyone's results | The dashboard resolver runs the same check, for the space taken from the **platform context** (not from the browser), so nobody can ask for another space. |
| Identity can't be spoofed by the LLM | The account ID always comes from the Forge invocation context (`context.principal.accountId`), never from action inputs. |
| Product data access respects the user's permissions | All Confluence and Jira calls use `asUser()`. |
| No surprise write prompts | Quiz actions only touch RampUp's own storage, so they're `GET` (no confirmation card per answer). `create-learning-tasks` writes Jira data, and `register-questions` overwrites a team's question bank, so both are `CREATE` and Rovo asks for confirmation. |

| Personal data is erased when an account closes | A weekly `scheduledTrigger` (`src/privacy.js`) reports every stored account ID through Forge's personal data reporting API and deletes the sessions and answers of closed accounts. Calibration statistics hold no account IDs. See [PRIVACY.md](PRIVACY.md). |

Scopes: `storage:app`, `read:page:confluence`, `read:space:confluence`,
`read:content.permission:confluence`, `read:jira-work`, `write:jira-work`, `report:personal-data`.

## Try it

**Install link for judges:** [Install RampUp (Confluence + Jira)](https://developer.atlassian.com/console/install/a606e264-c6f1-42a3-bd62-d18f1f58170a?signature=AYABeOoaWICK%2FmtBtQYjfJo5gp0AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBQK0r6uPvULb79FS8bit11wAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDE2GnQDyYC1dZP7RQgIBEIA7QPo1NVhn8yN%2FLqaXk4iPvPKb13jFu4lsx98HiNMwNWYyH2PECkK7Y1selp7SDezLc%2BRoEClxGQNFK94AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFAqMgDcui5N1bGy90KRQyLAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMKttTg9z%2FeBohSvXOAgEQgDtAJPlw2CB2TLpPxkrTn%2FqjAWb3A7lNlxdJtbJ1LRRdfI%2F%2BenviW9WvOMAWngbScQ4ABU0qVr%2FSU38JTgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAeLqHaOv27%2BBDJrOssfq%2BvMAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAyixYgZgqtDjz5dnf8CARCAO6zPp2e9lb9a5TUhwMXQJUbYhWHeRr2qmE9mVbBbABMY3KZhYCnNdhVC2NA5AJwFoEmlj0rNrD8F0yv2AgAAAAAMAAAQAAAAAAAAAAAAAAAAAElQU63lR7Yfc0N0B3dWTrn%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJTwk2iH3G0rTUBu8ZQaRkaXNn4IbHMS%2Bdvd%2Bdb4NgOY9MZW%2FaoCmFH%2BYWYVuZiE0CtMl3i9SJiMoVSkt0D6h382QY%3D&product=confluence&product=jira). Requires a site with Confluence and Rovo enabled; Jira is optional (learning tasks).

1. In a Confluence space you can edit, open Rovo chat → **RampUp Builder** →
   *"Build an onboarding quiz for space ABC, including recent issues from Jira project ABC."*
   Confirm one card per topic.
2. As a new hire: Rovo chat → **RampUp Coach** → *"Start my onboarding quiz for space ABC."* Answer with A–D.
3. *"Show my knowledge map"*, then *"Create learning tasks in ABC"*.
4. Team lead: in the space sidebar, open **Apps → RampUp onboarding**.

## Develop

```bash
npm install
npm test                          # 39 unit tests (engine, stopping rule, calibration, batching, permissions, sources, dashboard, Jira tasks, privacy)
node sim/stopping.mjs             # the impact simulation: questions asked vs gap calls right
node sim/curve.mjs 400 4 10 5     # accuracy per question asked, adaptive vs random order
node sim/calibration.mjs          # does the bank get better with more new hires?
forge lint && forge deploy -e development
forge install -e development --site <your-site>.atlassian.net --product confluence
forge install -e development --site <your-site>.atlassian.net --product jira
```

Requires Node.js 22 or 24 (Forge doesn't support 26).

## Project layout

```
manifest.yml           agents, actions, MCP server, space page, scopes
src/engine.js          Bayesian active-learning engine (pure functions)
src/index.js           Rovo/MCP action handlers + permission check
src/resolver.js        dashboard backend
src/privacy.js         weekly personal data report + erasure
src/frontend/dashboard.jsx   UI Kit dashboard
sim/stopping.mjs       stopping-rule simulation (the headline impact numbers)
sim/curve.mjs          learning-curve simulation
sim/calibration.mjs    question-calibration simulation
test/*.test.mjs        unit tests with Forge APIs mocked
```

## Known limitations

- Question quality depends on the source pages. Template-only pages give weak questions.
- A learner who restarts the quiz sees the same question bank. Rotating banks is future work.
- Agent replies follow the user's Atlassian language settings.
- Calibration is an online approximation (it uses each learner's current estimate, not a full
  joint refit). Two answers saved in the same instant can overwrite one calibration update; that
  loses a data point and never corrupts the bank.

## What's next

Spaced-repetition follow-ups, Teamwork Graph signals (who to ask about each gap), and a
Marketplace listing.
