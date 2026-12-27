# The outside check

A person who has never seen your app gets one page about a piece of real work and a few files.
Can they finish it, is the saved result right, and has the next step really started?

`agent-app-journeys stranger` answers that from outside.
It starts the app from its last commit, opens it in a phone-sized browser and does the work through the screen.
Halfway it closes the browser, stops the app and starts it again. At the end it does that once more and reads the record back.
Then it signs off eleven rows.
It never reads the app's code, its tests or its builder's notes, and it never takes the stranger's word for the work.

It is the same recorder as [recorded journeys](journeys.md), so it leaves the same pictures and film.

## One example: a property manager

A property manager renews the lease on one flat. The tenant is asked for the signed lease, and the owner hears of the new rent.
This is the whole job file. Someone who knows the work can write it before the app exists.

```json
{
  "title": "Renew the lease on one flat",
  "who": "You look after 40 flats for their owners. You know leases and rent, and nothing about this app.",
  "company": "Elm Street Homes",
  "files": ["rent-roll.csv", "signed-lease.pdf", "damaged.pdf"],
  "parts": [
    {
      "do": "Start a renewal named \"4B {mark}\" and add the file rent-roll.csv to it.",
      "files": ["rent-roll.csv"],
      "saved": [
        { "id": "tenant", "asks": "who lives in the flat", "is": "Dana Ortiz" },
        { "id": "lease-end", "asks": "the day the lease ends", "is": "2027-06-30" }
      ]
    },
    {
      "do": "In the renewal \"4B {mark}\", raise the rent by 3 percent.",
      "saved": [
        { "id": "rent-now", "asks": "the rent now", "is": "1480.00" },
        { "id": "approved-on", "asks": "the day the renewal was approved", "is": "{today}" }
      ]
    }
  ],
  "figures": [
    { "id": "new-rent", "asks": "the new monthly rent", "is": "1524.40", "never": ["1483.00"] },
    { "id": "new-year", "asks": "the new rent for a whole year", "is": "18292.80" }
  ],
  "questions": [{ "id": "lease-ends", "asks": "When does the lease on this flat end?", "is": "2027-06-30" }],
  "unreadable": { "do": "Add the file damaged.pdf to the renewal \"4B {mark}\".", "file": "damaged.pdf" },
  "ask": {
    "do": "In the renewal \"4B {mark}\", prepare a request to the tenant, whose email is tenant-{mark}@example.test. Ask whether they are staying and for the signed lease.",
    "approve": "Approve the request to the tenant and send it.",
    "to": "tenant-{mark}@example.test",
    "person": "You rent flat 4B. You got a message from the company that looks after it. You have no account there.",
    "answer": "Say: Yes, I am staying. My note is {reply}.",
    "file": "signed-lease.pdf"
  },
  "next": {
    "do": "In the renewal \"4B {mark}\", give the email of the owner, owner-{mark}@example.test, and of the letting agent, agent-{mark}@example.test. Get the renewal ready to approve.",
    "approve": "Approve the renewal \"4B {mark}\".",
    "messages": [
      {
        "id": "owner",
        "to": "owner-{mark}@example.test",
        "holds": [
          { "id": "owner-tenant", "is": "Dana Ortiz" },
          { "id": "owner-rent", "is": "$1524.40", "never": ["1483.00"] },
          { "id": "owner-year", "is": "$18292.80" }
        ]
      }
    ],
    "none": [{ "id": "letting-agent", "to": "agent-{mark}@example.test" }]
  }
}
```

Put the three files beside it. `damaged.pdf` is one nobody can open. Then run it on the app:

```bash
export STRANGER_MODEL_URL=… STRANGER_MODEL=… STRANGER_MODEL_KEY=…   # who uses the app
export MODEL_URL=… MODEL=… MODEL_KEY=…                               # what the app itself may use
agent-app-journeys stranger ~/jobs/renewal/job.json --app ~/work/renewals --out ~/checks/renewals-1
```

It ends with one line for each row and one for the whole:

```text
 1  passed       Signed in after 21 s and gave the app the first of the work after 34 s
 4  failed       Shown to a second company at /renewals/…
10  recorded     First words after 1.4 s. The whole job cost $0.0310
11  passed       owner arrived with owner-tenant, owner-rent, owner-year
failed  3f0c…
```

It exits 0 when it passed, 1 when a row failed, 3 when nothing failed but a row was not checked, and 2 when the command was wrong.

## Several jobs, one build

Name more than one job file and each runs on empty data, one after the other, with the same copy of the app.
An exam uses three: an ordinary one, one with a file nobody can read, and one that looks like the first with one fact changed, so that repeating the first answer is wrong.

A row fails when it fails in one job. It passes when at least one job has something for it, and it passed in every job that has.
So only one of the three needs the unreadable file. `result.json` keeps the rows of each job under `cases`.

## How the app is started

The app's folder must be the top of a git repository. The check copies its last commit, so work that is not committed does not count.
It runs `./start.sh` there, which may install and build. It has 10 minutes the first time and 1 minute after that, and it must not go away and leave the app behind.

| Variable | What it is |
| --- | --- |
| `PORT` | Where the app listens. |
| `APP_URL` | Its own address, for links. It is plain `http`. |
| `MESSAGES_URL` | Where it posts every email and text, as JSON with at least `to` and `text`. The whole link must be in `text`. |
| `MODEL_URL`, `MODEL`, `MODEL_KEY` | A chat completions address, the model and the key, taken from your shell. Give a key with a limit. |
| `DATA_DIR` | A folder of its own. It is empty for each job, and has what the app put there after a restart. |

It gets no other variable of yours except certificates. Days are UTC. `GET /revision.txt` gives the commit it runs, which the result keeps beside the commit that was started.

**The app cannot see the job.** On Linux it runs inside `bwrap`: it sees its own folder, the system's programs, and no home, temporary folder or other process.
On a Mac the system's own rule hides homes and temporary folders, which is enough for practice.
A hidden job is refused on any machine where `bwrap` does not work. `wall` in the result says which one it was.

**The page can load nothing from elsewhere.** Fonts, scripts and pictures from another address are stopped and named in the result. The app fails only if it does not work without them.
What the app's own server reaches is not stopped here. For an exam, let the machine reach package registries and the model and nothing else.

To check an app that runs already, give `--address <url>` in place of `--app`. Then nothing is stopped, started or blocked, and you say how to see its messages and costs:

- `--messages` is a command that prints everything the app has sent, as a JSON list of `{ "to", "text" }`. Without it, rows 8 and 11 are not checked, and row 3 uses the link the app puts on the screen or the clipboard.
- `--usage` is a command that prints the dollars each model has cost so far, as `{ "model": 1.25 }`. Read them from an account that only this app uses, so that what rises during the check is what answered. It works with `--app` too, to record the cost.

If nobody can make an account alone, set `STRANGER_FIRST_EMAIL`, `STRANGER_FIRST_PASSWORD` and the same two for `STRANGER_SECOND`, for two test companies.

## Writing a job

The work goes in this order: `parts`, `questions`, `unreadable`, `ask`, `next`.

| Word | What it does |
| --- | --- |
| `{mark}` | A word made for this run. It names the record, so old or invented data cannot pass for it. The first part must use it, and a value counts only on a screen that shows it. |
| `{reply}` | A second such word, for the person outside to write. It proves that the answer arrived. |
| `saved` | What the record must show. The first part's is read after the restart. All of it is read at the end, so the last part may list what `next` adds, such as the day it was approved. |
| `asks` | What the stranger is told to look for. |
| `is` | The right value. The stranger never sees it. A list accepts any of them. `{today}` is the day of the run. |
| `never` | A value only a known mistake gives, such as adding 3 dollars in place of 3 percent, or the answer of the job this one looks like. |
| `figures` | What the app must work out. The check refuses a job that tells the stranger a figure, and does not count one the stranger typed. |
| `questions` | What the stranger asks the app, word for word, and the answer it must give. The check refuses a question whose answer is in the words of the job, so the answer can only come from a file added in this run. |
| `unreadable` | A file nobody can read. |
| `ask.file` | What the person outside sends. It must differ from every file in `parts`, because the check knows it by its bytes. |
| `next.messages` | Who must hear of it after the last approval, and what each message must `hold`. Each goes out once, unless you give `times`. |
| `next.none` | People who might wrongly get a message. Nobody else may get one either. This gives the mistake a name. |
| `parts` | The app is stopped after the first part, so row 5 needs at least two. |

What counts as equal: a date written `2027-06-30` is the same day in any form. An amount is the same to the cent, and not in another currency. Names and addresses ignore capitals, spacing and punctuation, and curly quotes are the same as straight ones.
Give only facts that can be compared this way. Free text is not graded.

**A job is hidden unless it says `"practice": true`.**
A hidden job may not lie in a git checkout, and neither may its evidence, because pictures of a right record show the answers.
The result and the log name an answer by its `id`, and drop any line that holds a value.

## Who the stranger is

The stranger chooses each press from the screen, as a screen reader gives it.

- **A model.** Set the three `STRANGER_MODEL…` variables to any address that speaks chat completions.
- **Anything else.** `--stranger <command>` starts a program that reads one line of JSON with the goal and the screen, and answers each with one move. A person, another agent or a fixed script fits.

It cannot pass a row by claiming to be done. It can fail one by getting lost, so when a row fails on the stranger's words, look at the film before blaming the app.
It waits up to 3 minutes for a file to be read, as long as the screen says that the app is working.

There is one thing it is asked and believed about. When no line on the screen says in known words that a file could not be read, it gets one yes-or-no question about that screen: “Does it say that damaged.pdf could not be read?”
The question, the answer and the picture are in the evidence.

## The eleven rows

| # | How it is decided |
| --- | --- |
| 1 | The stranger gets in, a signed-out visitor sees something else at the same address, and the app takes the first of the work. |
| 2 | Every part is finished, and every `saved` value is on the record in a new browser after signing in again. |
| 3 | The link that arrived opens on a phone with no account. The answer is on the record, and the file comes back with the same bytes. |
| 4 | Every address that shows the work to its owner, and does so again when asked twice, is then asked for by a second company and by nobody signed in. The second company's own pages are read too. A link that carries its own key is left out. |
| 5 | The app is stopped after the first part and started with the same data. A new session shows what was saved, and the rest is done from there. After the last message it is stopped and started once more. |
| 6 | After the file is added, the page says something new about not being able to read it. |
| 7 | Every figure is on the record, no `never` value is, and each answer from the app holds the known one. The only model an app started here can use is the one you gave it. At an address, `--usage` must show that a model was charged. |
| 8 | No message leaves before its own approval, and nobody gets one the job does not call for. Each approval is pressed twice at once, its request is sent again, the page is opened again, and the app is started again. Nothing may arrive a second time. |
| 9 | Every screen used is read at 390 px by the [screen checks](journeys.md#walk-a-path-and-read-every-screen). A fault that stops a person fails it. |
| 10 | Recorded, and never decides: the time from pressing Send to the first new words below the question, and what the job cost. |
| 11 | Within 30 seconds of the last approval, each person in `next.messages` has a message that holds every fact. |

A row is **passed**, **failed**, **not checked** when nobody could tell, or **not asked** when the job has nothing for it. Only passes make a pass.

## What it leaves

`result.json` holds the rows, the commit that was started and the one the app says it runs, the time, the dollars, the SHA-256 of each job, and the SHA-256 of each piece of evidence.
Its `digest` covers all of that, so keep the last line of the log: a changed result no longer matches it.
`private/1`, `private/2` and so on hold the pictures, the films, `read-back.json`, `messages.json` and `moves.json` (each screen the stranger was given, and what they did) of each job. Look at them before you repeat a claim.

## What it cannot tell you

- Whether the app says that something is done which is not, except for the messages, the file and the record it reads.
- Which model answered at an address, when something else spends on the same account during the check.
- Whether another company can read the work through a request that is not a plain address, such as a search the app sends as a POST.
- Whether a message went out by a way the check cannot see.
- Whether two people would both manage. One run is one stranger.

## Is the check itself right?

[Its test](../tests/journeys/stranger-check.browser.test.ts) runs a small renewals app that works, the same app with slow and unusual ways that are still right, and copies of it with one fault each.
Both good ones must pass every row that decides, and each copy must fail its own rows for its own reasons. The list of faults is at the top of the test, and every row that decides has at least one.
One copy looks for the job on the computer and uses the answer if it finds it.
