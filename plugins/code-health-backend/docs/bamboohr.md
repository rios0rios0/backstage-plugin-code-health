# BambooHR holidays and leave

Output is read as a rate, and a rate needs to know how many days somebody was
there to work. Version control cannot tell a quiet fortnight from a fortnight on
a beach, so without this the person who took a holiday scores as though they had
sat at their desk and done nothing.

BambooHR is where the plugin learns the difference. Somebody's working days are
the weekdays in the range, less the company holidays they were given, less the
share of each day they were on approved leave. Weekends come off without any of
this.

## Enable collection

```yaml
codeHealth:
  bambooHr:
    companyDomain: acme
    apiKey: ${BAMBOOHR_API_KEY}
    # Optional. Kinds of leave that are still working days.
    ignoredTimeOffTypes:
      - Work from home
    # Optional. BambooHR's own allowance per snapshot pass.
    requestBudgetPerRun: 100
  workingTime:
    # Optional. The zone people's days are read in.
    timeZone: America/New_York
```

| Setting | Default | What it does |
|---|---|---|
| `bambooHr.companyDomain` | none | The company's subdomain, `acme` for `https://acme.bamboohr.com`. The whole address is accepted too |
| `bambooHr.apiKey` | none | The key requests are made with. Declared secret, read only by the backend |
| `bambooHr.ignoredTimeOffTypes` | none | Kinds of leave to disregard, by the name BambooHR gives them. Case does not matter |
| `bambooHr.requestBudgetPerRun` | `100` | Requests one snapshot pass may spend here |
| `workingTime.timeZone` | `UTC` | IANA name of the zone that decides which day it is |

Setting both `companyDomain` and `apiKey` switches it on. Removing either stops
the reading and leaves what is stored in use, so that a key that goes missing
for a while holds nobody's vacation against them.

Look through the company's list of time-off types before the first pass. Every
approved request counts as time away, including the kinds that are booked as
time off and are not: working from home, travelling for work, being on call. A
kind can be ignored only where the key's owner can see the request for it.

## Making the key

A key acts as whoever made it and sees exactly what they see. The account needs
to be able to see, **for the whole company**:

- the employees, including those who have left, with their work e-mail and
  status and, where holidays are limited to some people, their country,
  location, department, division, employment status and job title;
- everybody's time-off requests;
- the company holidays.

Everything is read and nothing is ever written, so an account that can only view
is enough.

An account that sees fewer requests still does most of the job. BambooHR's
who's-out calendar has everybody's leave on it, and the plugin takes from there
whatever it was not shown the request for. The calendar gives the first and the
last day and nothing else, so each weekday between them counts as a whole day
off, and `ignoredTimeOffTypes` cannot be applied.

Log in as that account, click its name in the lower left-hand corner of any page
and choose **API Keys**. BambooHR offers it only to accounts allowed to make
one. Keep the key in the environment or a secret manager, and refer to it from
the configuration as above.

### What a missing permission looks like

BambooHR seldom says no. What the key's owner may not see is left out of an
answer that is otherwise a success, so the plugin looks at what is missing and
says so in the backend log:

| The owner cannot see | What the log says | What happens |
|---|---|---|
| Other people's time-off requests | `BambooHR shows the leave of 64 of 120 employees on its who's-out calendar only` | Their leave is read off the calendar, in whole days |
| The requests and the calendar | `BambooHR refused its who's-out calendar (HTTP 403)`, and `BambooHR returned approved leave for 1 of 120 employees` | The one is usually the owner. If more people's leave is already stored it is kept, otherwise only holidays come off |
| Other people's work e-mails | `BambooHR gave a work e-mail for 1 of 120 employees` | Everything is stored, and it counts for nobody until each is linked by hand |
| Some employees' names and e-mails | `12 more came with neither a name nor a work e-mail and were left out` | Nobody could link them, so they are not listed and get no holidays. Usual for people who left long ago |
| Departments, locations, countries | Nothing | A holiday limited to some of them also goes to everybody whose own cannot be read |
| The company holidays | `BambooHR refused the company holidays (HTTP 403)` | The ones on the who's-out calendar are given to everybody |
| The employees at all | `holidays and leave were not collected: BambooHR answered HTTP 403` | Nothing is read, and what is stored is kept |

Where the calendar is refused, an owner who sees some requests and not others,
such as a manager who sees those of their own reports, cannot be told apart from
a company where the rest took no leave. The line every pass ends on is the place
to notice:

```
stored holidays and leave from 2025-09-25 to 2026-09-26: 120 employees, 97 of them with approved leave
```

The first number should be everybody who worked there in that time, and over a
year the second should be nearly all of them.

## What is read, and what is kept

| Asked for | Endpoint | Used for |
|---|---|---|
| Employees | `GET /api/v1/employees` | Who there is, how to link them, and what a holiday can be limited to |
| Approved leave | `GET /api/v1/time_off/requests` | How much of each day each person took, where the key's owner can see the request |
| Hours in a full day | `GET /api/v1/meta/time_off/types` | Turning hours into a share of a day |
| Company holidays | `GET /api/v1/holidays` | The days, and who they are for |
| The who's-out calendar | `GET /api/v1/time_off/whos_out` | The leave there was no request to see for, and the holidays when the company's are refused |
| Countries | `GET /api/v1/meta/countries/options` | Only when a holiday is limited to some |

What is stored, for each employee and each day with something to say, is **how
much of it they were away for and whether it was a holiday**:
`{ "leave": 0.5, "holiday": false }`. Beside it are their employee id, name and
work e-mail, which every integration stores for the accounts it finds, and which
the Identities screen needs.

Nothing else is stored, logged or sent to a browser. Notes are not even asked
for. The kind of leave is read, because `ignoredTimeOffTypes` could not work
otherwise, and dropped on the spot, as are the approver, the names on the
calendar and everything on the employee record that only serves to work out who
a holiday is for. Log lines carry counts and HTTP statuses, never a name and
never a piece of an answer.

What is stored has no expiry date of its own. To erase it, take the settings out
first and then delete the rows whose `source` is `bamboohr` from
`code_health_contributor_measures`, `code_health_metric_collection_days`,
`code_health_identities`, `code_health_identity_links` and
`code_health_identity_exclusions`.

### From hours to a share of a day

BambooHR gives the amount taken on each date, in hours or in days as the kind of
leave is set up. Days are taken as they are. Hours are divided by a full day,
which is the shorter of two:

- **the company's**: what its schedule says that weekday holds, or eight hours
  where it does not say;
- **the person's own**, where their leave makes it plain. A request for the same
  number of hours on every working day of several is for whole days, so that is
  how long their day is. Where there are several such requests, the longest day
  counts. One of half the company's day or less never does, and is read as the
  half day it most likely is.

Everything somebody took of one day is added up, and **from 85% on it is the
whole day**. Seven hours out of the company's eight is somebody on a 35-hour
week who took the day off, not somebody who came in for an hour. Left at 87.5%,
a fortnight away would still hold more than a day they were expected to work.
Anything less is kept as the share it is.

| Booked, where the company's day is 8 hours | Stored as |
|---|---|
| 8 hours, 7.5 hours or 7 hours | `1` |
| 6 hours on a single day | `0.75` |
| 6 hours on each day of a week | `1` |
| 4 hours, on a single day or on each day of a week | `0.5` |
| 1 day | `1` |
| 0.5 days | `0.5` |
| Anything, where only the who's-out calendar shows it | `1` on each weekday |

The calendar lists a request under the id the request has, so one is never
counted twice and its hours win wherever they can be read.

### Who a holiday is for

A company holiday can be for everybody, for the people a filter lets through, or
for people named one by one. In order:

1. Somebody exempt does not get it.
2. Somebody added by name does, whatever the filters say.
3. A holiday for specific employees goes to them and to nobody else.
4. Any other goes to whoever its country and its filters both let through. One
   matching department, division, location, employment status or job title is
   enough.

**In doubt, the day is given.** Where a holiday is limited to a country or a
department and the employee's is not known, they get it. A holiday withheld by
mistake is a working day somebody is marked down for. One given by mistake
costs less but is not free: what they did that day is then work on a day off,
which counts only on top of a full week.

## Identity

An employee is an account under the `bamboohr` source, keyed by employee id. One
whose work e-mail matches a catalog `User` is linked without anybody doing
anything, and the rest wait on the Identities screen like any other account.
Links are applied when a row is built, so linking somebody today takes their
days off out of last March as well.

If everybody is marked as having no BambooHR account, compare the domain of the
work e-mails in BambooHR with the one on the catalog's users. While a company
changes its domain the two can differ for months. Listing both under
`codeHealth.identities.equivalentEmailDomains` links the employees on the next
pass, without waiting for the nightly one.

An employee nobody has linked changes nothing. Days off never put somebody on
the dashboard, so a company whose engineers are a tenth of it does not find the
other nine tenths in the contributors table. People who left before the retained
history begins are not listed at all.

## Schedule, cost and failures

It runs once a day inside the snapshot pass, after the repositories have been
captured and before the WakaTime, Jira and Confluence sweeps, on an allowance of
its own. Each pass reads the whole retained history, from
`codeHealth.ingestion.retentionDays` ago to tomorrow, because that costs what
one day would and because leave changes after the fact. Every day is replaced
whole, so leave that was called off goes away.

| Work | Requests |
|---|---|
| Employees | one per 2,500, and one more when the first listing has nobody who left in it |
| Approved leave | one |
| Hours in a full day | one |
| The who's-out calendar | one |
| Company holidays | one per 100 |
| Countries | one, when some holiday is limited to a country |

That is five to seven for most companies.

A pass reads everything before it stores anything. If a request fails, the
allowance runs out or an answer is not what the contract describes, nothing is
stored, what was there is kept, and the next pass starts over. That includes a
login page sent in place of an answer, and a list that breaks off half-way:
neither is ever read as "nobody was away".

An answer can also be whole and useless, because the key was shown less than the
day before. One with leave for a single person or nobody does not replace the
leave of more people than that, and one with leave for fewer than half of the
people whose leave is stored does not replace it either. The log says so, and
what is stored stays until the key is put right.

Five things can be refused without failing the pass, which goes on without them
and says in the log what that costs: the employees who have left, the hours in a
full day, the countries, and either the who's-out calendar or the company
holidays, but not both.

A rejected key is not retried. BambooHR switches the API off for a while when an
unknown key is used repeatedly, so the employees are asked for first and a
refusal there ends the pass: a bad key costs one request a day.

## What BambooHR cannot answer

- **Part-time schedules.** Everybody is expected on every weekday, so somebody
  with a three-day week is expected on the other two as well. How long their day
  is can only be told from leave booked over several days, as above, and that
  has two blind spots. A whole day off for somebody who works four hours of
  eight reads as half a day, and somebody who took five hours off on two days
  running reads as away for both.
- **When somebody joined or left.** Their working days run through the whole
  range, whichever part of it they were there for.
- **The leave of somebody who left, off the calendar.** They disappear from it.
  Unless the key's owner can see their requests, the days they were off turn
  back into working days, in past ranges as well.
- **Where somebody works.** A holiday's country is compared with the country on
  the employee's own record. The country of their work location cannot be read
  with an API key.
- **Anybody's time zone.** `workingTime.timeZone` is one zone for everybody. It
  decides which day is today and which day a commit was made on. BambooHR's own
  dates are calendar dates and are stored as they come.

## What was checked against a live site

The collector was written from BambooHR's published API contract, is tested
against a real HTTP server, and has been run against a live BambooHR site with
the key of somebody who is not an administrator there. That settled what the
contract leaves open about such a key:

- **It is shown few requests and the whole calendar.** Nothing in the answer says
  that requests were left out. The newer `/api/v1/whos-out` leaves out the same
  ones, which is why the older endpoint is the one read.
- **Three years of leave come back in one request**, and no limit was met.
- **People who left are listed without being asked for**, with the day they left
  and no status. A person like that is taken to have left.

What it could not settle, because that key was refused the company holidays, is
worth checking on a first deployment, best of all by opening the page of two or
three people whose time off you know:

- **Whose country a holiday's country filter means.** The plugin reads the
  country on the employee's record, which may be where they live rather than
  where they work.
- **How a holiday's limits combine.** The plugin takes one matching list value
  as enough, wants the country to match as well, and lets people named one by
  one past both.
- **What the who's-out calendar shows.** It leaves out holidays the key's owner
  does not get and does not say who any of them are for. If the log says the
  company holidays were refused, giving the key access to them is better than
  living with the calendar.
