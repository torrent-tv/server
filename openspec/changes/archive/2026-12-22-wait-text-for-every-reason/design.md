# Design: wait-text-for-every-reason (torrent-tv/meta#239, field check of 2026-12-22, round 4)

Code anchors are server `origin/main` 189ded6; re-locate by name.

## 1. Facts

1. `formatWaitingText(measurements)` (`public/domain/waiting-text.js:234`) builds the third line from `unavailable`, a `Map`
   created on every call (`:265-281`, 15 entries), and `timing` (`:282-284`): `readinessUnavailable` gives "This proxy needs an
   update before playback can start", a finite `etaSeconds` gives "<duration> until playback", else
   `unavailable.get(readinessReason ?? "forecast-not-received") ?? "Required playback measurements are unavailable"`.
2. `minimum-safe-delay` is the entry "Playback readiness has not been confirmed" (`:275`).
3. The overlay (`public/components/waiting/waiting.js`) takes the reason from `WaitingModel.update(...).reason`
   (`#onProxyMeasured`, `:93-125`, `readinessReason: unified.reason`) and renders with `#render` (`:258`). A new wait starts at
   `#onStateChanged` (`:170-`, `this.#waitSequence += 1`) and at `#onFileChosen` (`:214-`, `this.#waitSequence += 1`); both
   already reset the wait's other state.
4. The existing expectations of the default text and of the two removed keys: `test/waiting-text.test.js:5-10`
   (`encode-rate-unavailable`), `:68-70` (`download-schedule-unavailable`), `:73-78` (the default for
   `cushion-exceeds-storage` and `download-slower-than-playback`, "names no disk" included). `git grep` of 2026-12-22 for the
   two keys and the default text in proxy, server, ha-addon, infra and meta `origin/main`: code and tests only in server
   (`waiting-text.js:272`, `:274`, `:284`, `test/waiting-text.test.js:6`, `:69`, `:76`); history in the changelogs
   (server `CHANGELOG.md:607`, proxy `CHANGELOG.md:1057`, ha-addon `CHANGELOG.md:1425`) and meta research notes, which are
   not changed; an open change, proxy `openspec/changes/forecast-shared-resources` (`tasks.md:70`, `:107`, `:186-189`,
   `:227-233`, `design.md:570-572`), which plans the removal of `encode-rate-unavailable` from the page and a test that it
   "now gives Required playback measurements are unavailable" (see 4.3).
5. Diagnosis, case 1: reasons of the 37 `playback readiness` lines of the session: `minimum-safe-delay` 31,
   `encoder-input-path-unknown` 2, `trajectory-safe-now` 2, `run-open-unavailable` 1, `init-size-unavailable` 1.

## 2. Decisions

1. Principle: a tolerant reader. A consumer of a vocabulary another component owns reads an unknown value with the meaning the
   contract guarantees for it; here `ready: false` is a wait (`readinessVerdict` rule 5), so the text of an unknown reason is
   the text of a wait that is not confirmed.
2. `public/domain/waiting-text.js`:
   1. `const UNCONFIRMED_TEXT = "Playback readiness has not been confirmed"` and a module-level `const REASON_TEXT = new Map([...])`
      holding the 13 entries that stay (the 15 of fact 1 less `encode-rate-unavailable` and `download-schedule-unavailable`);
      `minimum-safe-delay` maps to `UNCONFIRMED_TEXT`, so the sentence has one owner in the file.
   2. `export function hasReasonText(reason) { return REASON_TEXT.has(reason); }`.
   3. `timing` ends `REASON_TEXT.get(measurements.readinessReason ?? "forecast-not-received") ?? UNCONFIRMED_TEXT`.
      `readinessUnavailable` and a finite `etaSeconds` keep their precedence.
3. `public/components/waiting/waiting.js`: a field `#unmappedReasonsSaid = new Set()`, emptied where `#waitSequence += 1` runs
   (both places of fact 3). At the end of `#onProxyMeasured`, before `#render()`: when `!hasReasonText(unified.reason)` and the
   set lacks it, add it and
   a `console.debug` of the line `[wait-text] reason <reason> has no text of its own; shown as "<UNCONFIRMED_TEXT>"`
   (`UNCONFIRMED_TEXT` exported with `hasReasonText`). The place is `#onProxyMeasured` because the reason reaches the overlay
   there; `#onBuffer` only repeats the model's last reason. Level `debug`, as the file's other lines (`[wait-start]`,
   `[wait-estimate]`), which the field log carries (field check 4 client log: `debug: [wait-start] wait=1 ...`). A ready
   answer's reason (for example `trajectory-safe-now`) has no text either and is logged once the same way; the line is true
   for it.
4. Rule 3 of `AGENTS.md` "Process" (a changed or removed value is searched in every repository and changed in the same task):
   1. Server: the three places of fact 4 and their tests, in this commit.
   2. The changelogs and meta research notes are history: not changed.
   3. Proxy `openspec/changes/forecast-shared-resources` `tasks.md:186-189`, `:227-233` and `design.md:570-572` restate what
      the server does with `encode-rate-unavailable` and with a reason it does not map (the removed default text). They are
      edited in the proxy repository; where that edit is committed is a question for the coordinator (tasks, "Open question"),
      since a commit that holds only OpenSpec files is refused by `commit-changesets`. Not a code change here.
5. Contract and proxy: unchanged.

## 3. Order and pairing

First server commit of round 4. Independent of the other two changes of the round, except that `answer-without-forecast-keeps-held`
(second) adds a second `[wait-text]` line in the same function and reuses the same per-wait reset.

## 4. Docs and log

1. `docs/layout.md`: no statement of the wait text today; none added.
2. Log: `[wait-text] reason <r> has no text of its own; shown as "Playback readiness has not been confirmed"`, once per wait and
   reason. Field reading: 0 samples of the default text in the whole session; each `[wait-text]` line names a reason that the
   proxy log of the same window also shows (for example `init-size-unavailable` at 14:38:32.170 of field check 4).
