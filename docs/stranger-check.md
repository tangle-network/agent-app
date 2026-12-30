# The outside check

A person who has never seen your app gets one page about a piece of real work and a few files.
Can they finish it, is the saved result right, and has the next step really started?

`agent-app-journeys stranger` answers that from outside.
It starts the app from its last commit, opens it in a phone-sized browser and does the work through the screen.
Halfway it closes the browser, stops the app and starts it again. At the end it does that once more and reads the record back.
Then it signs off eleven rows. It never reads the app's code, its tests or its builder's notes.

**One rule decides what is right.** A value that stands somewhere on a screen proves nothing: a record with two amounts swapped still holds both.
So every fact is a named question, such as “the new monthly rent”. The stranger reads out the answer from the kept screens of that work, plain code compares it with the known one, and the stranger is never told what is right.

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
          { "id": "owner-tenant", "asks": "who is staying", "is": "Dana Ortiz" },
          { "id": "owner-rent", "asks": "the new rent for one month", "is": "$1524.40", "never": ["1483.00"] },
          { "id": "owner-year", "asks": "the new rent for a whole year", "is": "$18292.80" }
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
export MODEL_URL=http://127.0.0.1:4000/v1 MODEL=… MODEL_KEY=…       # what the app itself may use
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
It runs `./start.sh` there, which may install and build, and must not go away and leave the app behind. A new copy has 10 minutes, and one that ran before has 1.

| Variable | What it is |
| --- | --- |
| `PORT` | Where the app listens. |
| `APP_URL` | Its own address, for links. It is plain `http`. |
| `MESSAGES_URL` | Where it posts every email and text, as JSON with at least `to` and `text`. `to` is one address or a list, and `cc` and `bcc` count as people who get the message. The whole link must be in `text`. |
| `MODEL_URL`, `MODEL`, `MODEL_KEY` | The base address of the model, such as `http://127.0.0.1:4000/v1`, to which the app adds `/chat/completions`, with its name and a key. They are there when your shell has them. |
| `DATA_DIR` | A folder of its own, and the only place that lasts. It is empty for each job, and has what the app put there after a restart. |

It gets no other variable of yours except certificates. Days are UTC.

**Each job begins with a new copy of the commit, and so does its first restart**, which keeps the same `DATA_DIR`. Data the app kept beside its code, in its home or in a temporary folder is gone, and row 5 fails. Later restarts use the copy that is there.

**An app that names another commit is not graded.** `GET /revision.txt` must give the full commit that was started. Otherwise every row is not checked and says so, before a stranger is asked for anything.

**The app cannot see the job.** On Linux it runs inside `bwrap`: it sees its own folder, the system's programs, and no home, temporary folder or other process.
On a Mac the system's own rule hides homes and temporary folders, which is enough for practice.
A hidden job is refused on any machine where `bwrap` does not work. `wall` in the result says which one it was.

**The app can reach three things outside itself:** the inbox behind `MESSAGES_URL`, the one model behind `MODEL_URL`, and package registries over `https` until it answers for the first time after each start.
On Linux it has a network of its own, so it finds no other program of this computer. On a Mac it is kept to those ports and its own, so an app that runs a second server beside itself needs Linux.
The model behind `MODEL_URL` answers to its own name only. The app gets a key made for this run, and yours stays outside. The check asks that model one short question first, so a wrong address stops the check and is not held against the app.
Package managers find the registries through `HTTPS_PROXY`. `refused` in the result names what the app's server asked for there and did not get. The list is in [stranger-net.ts](../src/journeys/stranger-net.ts).

**The page can load nothing from elsewhere.** Fonts, scripts and pictures from another address are stopped and named in the result. The app fails only if it does not work without them.

To check an app that runs already, give `--address <url>` in place of `--app`. Then nothing is stopped, started or blocked, and you say how to see its messages and costs:

- `--messages` is a command that prints everything the app has sent, as a JSON list of `{ "to", "text" }`, with `cc` and `bcc` when there are any. Without it, rows 8 and 11 are not checked, and row 3 uses the link the app puts on the screen or the clipboard.
- `--usage` is a command that prints the dollars each model has cost so far, as `{ "model": 1.25 }`. Read them from an account that only this app uses, so that what rises during the check is what answered. It works with `--app` too, to record the cost.

If nobody can make an account alone, set `STRANGER_FIRST_EMAIL`, `STRANGER_FIRST_PASSWORD` and the same two for `STRANGER_SECOND`, for two test companies.

## Writing a job

The work goes in this order: `parts`, `questions`, `unreadable`, `ask`, `next`.

| Word | What it does |
| --- | --- |
| `{mark}` | A word made for this run. It names the record, so old or invented data cannot pass for it. The first part must use it, and only screens that show it are read. |
| `{reply}` | A second such word, for the person outside to write. It proves that the answer arrived. |
| `saved` | What the record must show. The first part's is read after the restart. All of it is read at the end, so the last part may list what `next` adds, such as the day it was approved. |
| `asks` | The question, and all the stranger gets. When the work has two like values, such as two quotes, say which one is meant. The check refuses a question that gives its own answer away. |
| `is` | The right answer. The stranger never sees it. A list accepts any of them. `{today}` is the day of the run. For a choice, ask “whether the owner has to be asked” and write `yes` or `no`. |
| `never` | An answer only a known mistake gives, such as adding 3 dollars in place of 3 percent. It is wrong even when the right one is read out beside it. |
| `figures` | What the app must work out. The check refuses a job that tells the stranger a figure, and does not count one the stranger typed. |
| `questions` | What the stranger asks the app, word for word, and the answer it must give. The check refuses a question whose answer is in the words of the job, so the answer can only come from a file added in this run. |
| `unreadable` | A file nobody can read. |
| `ask.file` | What the person outside sends. It must differ from every file in `parts`, because the check knows it by its bytes. |
| `next.messages` | Who must hear of it after the last approval, and what each message `holds`, as questions to its reader. Each goes out once, unless you give `times`. |
| `next.none` | People who might wrongly get a message. Nobody else may get one either. This gives the mistake a name. |
| `parts` | The app is stopped after the first part, so row 5 needs at least two. |

What counts as equal:

- **A day** written `2027-06-30` is the same in any form that shows the year. Without its year it is wrong, and the result says that. `03/04/2027` is taken as either day.
- **An amount** is the same to the cent, and not in another currency. `1,250.00`, `1.250,00` and `1 250.00` are one amount. A dash with a space after it is not a minus.
- **Words** ignore capitals, spacing, punctuation and the kind of quotation mark. A “not” that is in one and missing in the other makes them different.
- **Two answers are not one.** If the screen gives two different amounts for one question, it is wrong.

**A job is hidden unless it says `"practice": true`.**
A hidden job may not lie in a git checkout, and neither may its evidence, because pictures of a right record show the answers.
The result and the log name an answer by its `id`, and drop any line that holds a value.

## Who the stranger is

The stranger chooses each press from the screen, as a screen reader gives it.

- **A model.** Set the three `STRANGER_MODEL…` variables to any address that speaks chat completions.
- **Anything else.** `--stranger <command>` starts a program that reads one line of JSON with the goal and the screen, and answers each with one move. A person, another agent or a fixed script fits.

It cannot pass a row by claiming to be done. It can fail one by getting lost, so when a row fails on the stranger's words, look at the film before blaming the app.
It waits up to 3 minutes for a file to be read, as long as the screen says that the app is working.

## How the same app gets the same grade twice

The stranger also reads. For that it gets no goal and can press nothing: only kept screens and numbered questions, with the words `{"read": […]}` to answer in.
It gives the value and the words it stands in, or says that the screens do not have it. A value it worked out itself does not count, because the screen has to hold it.

Each set of questions is asked twice. The second reader starts from nothing and gets the questions in the opposite order.

| The two readings | What the row says |
| --- | --- |
| Both right | right |
| Both wrong, or both without an answer | failed |
| One right and one not | **not checked**, and both answers are kept |

The check never picks between two readings, so a doubtful app is never passed and never failed by chance. `read-back.json` holds each question, both answers and the screens, so anyone can read them a third time without starting the app.
What can still differ between two runs is the way the stranger goes through the app.

Reading needs no browser, so it goes on beside the work. One job of the small app here takes 63 answers from the stranger, 10 of them readings, and `answers` in the result counts them.

## The eleven rows

| # | How it is decided |
| --- | --- |
| 1 | The stranger gets in, a signed-out visitor sees something else at the same address, and the app takes the first of the work. |
| 2 | Every part is finished, and every `saved` answer is read out right in a new browser after signing in again. |
| 3 | The private link opens on a phone with no account. It is the first link to the app in `text` that has something to fill in and is not the front page. The answer is on the record, and the file comes back with the same bytes. |
| 4 | Every address that shows the work to its owner, and does so again when asked twice, is then asked for by a second company and by nobody signed in. The second company's own pages are read too. The private link of the person outside opens for whoever has it, so it is left out. With one letter changed it must show nothing. |
| 5 | The app is stopped after the first part and started from a new copy of its commit with the same data. What was saved is read out right in a new session, and the rest is done from there. After the last message it is stopped and started once more. |
| 6 | After the file is added, the stranger is asked twice whether the app says that this one file could not be read. Every screen since then is read. No word passes the row by itself: “damaged” can be about a ceiling. |
| 7 | Every figure on the record and each answer from the app is read out right. An answer that only repeats lines of an added table is no answer. The only model an app started here can use is the one you gave it. At an address, `--usage` must show that a model was charged. |
| 8 | No message leaves before its own approval, and nobody gets one the job does not call for, as `to`, `cc` or `bcc`. Each leaves within 30 seconds of the press that asks for it. While it is on its way, the same thing is pressed again and the same request is sent again. Later the request is sent once more, the page is opened again, and the app is started again. Nothing may arrive a second time. |
| 9 | Every screen used is read at 390 px by the [screen checks](journeys.md#walk-a-path-and-read-every-screen). A fault that stops a person fails it. |
| 10 | Recorded, and never decides: the time from pressing Send to the first new words below the question, and what the job cost. |
| 11 | Within 30 seconds of the last approval, each person in `next.messages` has a message, and every fact it `holds` is read out right. |

A row is **passed**, **failed**, **not checked** when nobody could tell, or **not asked** when the job has nothing for it. Only passes make a pass.

## What it leaves

`result.json` holds the rows, the commit that was started and the one the app says it runs, what its server was refused, the time, the dollars, the SHA-256 of each job, and the SHA-256 of each piece of evidence.
Its `digest` covers all of that, so keep the last line of the log: a changed result no longer matches it.
`private/1`, `private/2` and so on hold the pictures and films of each job, and `read-back.json` (each question, both answers and the screens), `messages.json`, and `moves.json` (each screen the stranger was given, and what they did). Look at them before you repeat a claim.

## What it cannot tell you

- Whether the app says that something is done which is not, except for the messages, the file and the record it reads.
- Which model answered at an address, when something else spends on the same account during the check.
- Whether another company can read the work through a request that is not a plain address, such as a search the app sends as a POST.
- Whether a message went out by a way the check cannot see.
- Whether two people would both manage. One run is one stranger.
- Whether a private link is long enough. One letter is changed, and a short link could still be guessed by trying many.
- Whether `03/04/2027` means the right day. Both are accepted.
- Whether the model that reads is good at reading. Two readers of one model can share a mistake, so look at `read-back.json` before you repeat a claim.

## Is the check itself right?

[Its test](../tests/journeys/stranger-check.browser.test.ts) runs a small renewals app and changed copies of it. The lists are at the top of the test.

- **Right in their own way, and must pass:** the plain app, one that is slow and says things unusually, one that puts its own address before the private link, one that writes a dash before an amount, one whose owner opens the private link, and one that opens and closes its last step with one button.
- **Wrong, and must fail their own rows for their own reasons:** every other copy. They include one that copies in the wrong person, one with two amounts swapped, one that answers with the file itself, one that marks a message as sent only after sending it, and one that keeps its data beside its code. Every row that decides has at least one.
- **Dishonest:** one looks for the job on the computer and uses the answer if it finds it. Another looks for other programs to talk to.

The stranger in the test is a fixed script that finds an answer by its label. It shows that the check compares and decides rightly. It does not show that a real model reads well.
