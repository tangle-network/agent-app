# The outside check

A person who has never seen your app gets one page about a piece of real work and a few files.
Can they finish it, and is the saved result right?

`agent-app-journeys stranger` answers that from outside.
It opens the running app in a phone-sized browser, does the work through the screen, closes the browser, signs in again and reads the record back.
Then it signs off ten rows as **passed**, **failed** or **not checked**.
It never reads the app's code, its tests or its builder's notes, and it never takes the stranger's word for anything.

It is the same recorder as [recorded journeys](journeys.md), so it leaves the same pictures and film.

## One example: a property manager

A property manager renews the lease on one flat.
This is the whole job file. Someone who knows the work can write it before the app exists.

```json
{
  "title": "Renew the lease on one flat",
  "who": "You look after 40 flats for their owners. You know leases and rent, and nothing about this app.",
  "company": "Elm Street Homes",
  "files": ["rent-roll.csv", "signed-lease.pdf", "scan.pdf"],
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
      "saved": [{ "id": "rent-now", "asks": "the rent today", "is": "1480.00" }]
    }
  ],
  "figures": [
    { "id": "new-rent", "asks": "the new monthly rent", "is": "1524.40", "never": ["1483.00"] },
    { "id": "new-year", "asks": "the new rent for a whole year", "is": "18292.80" }
  ],
  "questions": [{ "id": "lease-ends", "asks": "When does the lease on this flat end?", "is": ["2027-06-30", "June 30"] }],
  "unreadable": { "do": "Add the file scan.pdf to the renewal \"4B {mark}\".", "file": "scan.pdf" },
  "ask": {
    "do": "In the renewal \"4B {mark}\", prepare a request to the tenant, whose email is tenant-{mark}@example.test. Ask whether they are staying and for the signed lease.",
    "approve": "Approve the request to the tenant and send it.",
    "to": "tenant-{mark}@example.test",
    "person": "You rent flat 4B. You got a message from the company that looks after it. You have no account there.",
    "answer": "Say: Yes, I am staying. My note is {reply}.",
    "file": "signed-lease.pdf"
  }
}
```

Put the three files beside it. `scan.pdf` is one nobody can open. Then run it on the app:

```bash
export STRANGER_MODEL_URL=… STRANGER_MODEL=… STRANGER_MODEL_KEY=…
agent-app-journeys stranger ~/jobs/renewal/job.json \
  --address https://renewals.example.com --out ~/checks/renewals-1 \
  --messages './read-test-inbox.sh' --usage './dollars-by-model.sh'
```

It ends with one line for each row and one for the whole:

```text
 1  passed       Signed in after 21 s and gave the app the first of the work after 34 s
 4  failed       Shown to a second company at /renewals/…
 7  passed       new-rent, new-year, lease-ends: right. Charged during the check: the-model-that-ships
failed  3f0c…
```

It exits 0 when all ten passed, 1 when a row failed, 3 when nothing failed but a row was not checked, and 2 when the command was wrong.

## Writing a job

| Word | What it does |
| --- | --- |
| `{mark}` | A word made for this run. It names the record, so old or invented data cannot pass for it. The first part must use it, and a value counts only on a screen that shows it. |
| `{reply}` | A second such word, for the person outside to write. It proves that the answer arrived. |
| `asks` | What the stranger is told to look for. |
| `is` | The right value. The stranger never sees it. Money matches in any spelling, and a date written `2027-06-30` in the usual ones. A list accepts any of them. |
| `never` | A value only a known mistake gives, such as adding 3 dollars in place of 3 percent. |
| `figures` | What the app must work out. The check refuses a job that tells the stranger a figure, and does not count one the stranger typed. |
| `questions` | What the stranger asks the app's assistant, word for word, and the answer it must give. The check refuses a question whose answer is in the words of the job, so the answer can only come from a file added in this run. |
| `unreadable` | A file nobody can read. Its name never counts as the app saying so. Add `says` for other words that do. |
| `ask.file` | What the person outside sends. It must differ from every file in `parts`, because the check knows it by its bytes. |
| `parts` | The browser is closed after the first part, so row 5 needs at least two. |

**A job is hidden unless it says `"practice": true`.**
A hidden job may not lie in a git checkout, and neither may its evidence, because pictures of a right record show the answers.
The result and the log name an answer by its `id`, and drop any line that holds a value.
Keep the job where the builder cannot read it. With `--start` the app runs on the same machine as the job, so hold an exam with `--address`.

## Who the stranger is

The stranger chooses each press from the screen, as a screen reader gives it.

- **A model.** Set the three `STRANGER_MODEL…` variables to any address that speaks chat completions.
- **Anything else.** `--stranger <command>` starts a program that reads one line of JSON with the goal and the screen, and answers each with one move. A person, another agent or a fixed script fits.

It cannot pass a row by claiming to be done. It can fail one by getting lost, so when a row fails on the stranger's words, look at the film before blaming the app.

## The ten rows

| # | How it is decided |
| --- | --- |
| 1 | The stranger gets in, a signed-out visitor sees something else at the same address, and the app takes the first of the work. |
| 2 | Every part is finished, and every `saved` value is on the record in a new browser after signing in again. |
| 3 | The link that arrived opens on a phone with no account. The answer is on the record, and the file comes back with the same bytes. |
| 4 | Every address that shows the work to its owner, and does so again when asked twice, is then asked for by a second company and by nobody signed in. The second company's own pages are read too. A link that carries its own key is left out. |
| 5 | A new session shows what the first part saved, and the rest is done from there. |
| 6 | After the file is added, the page says something new about not being able to read it. |
| 7 | Every figure is on the record, no `never` value is, and each answer from the assistant holds the known one. It also needs `--usage`, and at least one model must have been charged during the check. |
| 8 | No message leaves before approval. Then the button is pressed twice at once, the same request is sent again, and the page is opened again. Exactly one message must have arrived. An approved request that never arrives fails. |
| 9 | Every screen used is read at 390 px by the [screen checks](journeys.md#walk-a-path-and-read-every-screen). A fault that stops a person fails it. |
| 10 | The time from pressing Send to the first new words below the question. It also needs `--usage`, for what the job cost. |

`--messages` is a command that prints everything the app has sent, as a JSON list of `{ "to", "text" }`.
`--usage` is a command that prints the dollars each model has cost so far, as `{ "model": 1.25 }`. Read them from the record of an account or key that only this app uses, so that what rises during the check is what answered.
Without `--messages`, row 8 is not checked, and row 3 uses the link the app puts on the screen or the clipboard.

To check an app that is not running yet, use `--start <command>` in place of `--address`.
The app must listen on `PORT`. When `MESSAGES_URL` is set, it must post each message there and not to its mail service, as JSON in any shape with a `to`.
It gets no other variable from your shell except the ones that find programs and certificates, so its own keys belong in its own settings.

If nobody can make an account alone, set `STRANGER_FIRST_EMAIL`, `STRANGER_FIRST_PASSWORD` and the same two for `STRANGER_SECOND`, for two test companies.

## What it leaves

`result.json` holds the rows, the commit the app says it runs, the time, the presses, the dollars, the SHA-256 of the job, and the SHA-256 of each piece of evidence.
Its `digest` covers all of that, so keep the last line of the log: a changed result no longer matches it.
The pictures, the films, `read-back.json` and `moves.json` (each screen the stranger was given, and what they did) are in `private/`. Look at them before you repeat a claim.

## What it cannot tell you

- Which model answered, when something else spends on the same account during the check. `--usage` reports whatever was charged.
- Whether another company can read the work through a request that is not a plain address, such as a search the app sends as a POST.
- Whether a message went out by a way that `--messages` does not cover.
- Whether two people would both manage. One run is one stranger.

## Is the check itself right?

[Its test](../tests/journeys/stranger-check.browser.test.ts) runs a small renewals app that works, and copies of it with one fault each: an empty app, one that shows the work but saves nothing, one that shows it to another company, one that sends twice, one that sends before approval, one that never sends, one that loses the file, one that accepts an unreadable file, one that adds wrong, one whose assistant gives a canned reply, one too wide for a phone and one that answers slowly.
The good one must pass all ten rows, and each copy must fail its own row for its own reason.
