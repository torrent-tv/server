# Design

Base: server, on top of the change `readiness-observation-work`.

## Paths

The three places of `public/components/loading/loading.js` that call `restateSoundtrack` and then
`SubtitlePlayback.onTransportReconnected()`: the seamless reconnect, the move to a second connection, and
`#recreateSessionUnderPlayer`. In each, after the soundtrack is restated and the new connection is the page's own.

## What is said, in order

1. The file: `POST /api/playback-plan` with `sourceKey`, `fileIndex`, `userAgent`, `consumerId` and `positionSeconds`, the place the
   viewer is at. This is the only request by which the proxy records a viewer's file (`Viewers.selectsFile`); without a position it
   would put the viewer at 0. The position is the player's when the request is sent, after the source is registered on the new
   connection, not the one kept from the loss: a seek made during the registration would otherwise be undone on the proxy.
   So `restateFile(fileIndex, positionNow, transport)` takes a function that reads it. `wantsToPlay` and `waitForReady` are not sent: the first would mark a playing viewer as waiting, the
   second would hold the answer. The answer's plan is not used.
2. The choice last told in this file, off and a downloaded file (told as off) included, after the first is answered: the proxy refuses
   a choice of a viewer or for a file it does not know (409). Off is said too, because the page cannot tell what the proxy holds: on
   the move to a second connection the viewer was never forgotten, and an off lost with the first connection would leave the
   embedded track chosen, for which later seeks wait.

`TorrentSession` owns the first request, beside `restateSoundtrack`; `SubtitlePlayback` owns the second. The reconnect does not
wait for either answer, so a second loss starts its own reconnect. The choice's state is
`reporting` from the reconnect until the second is answered, so a gate holds as for a choice just made, and the rule that a choice is
reported once does not suppress it: a new connection is a proxy that may not know it.

## Failure

A refused or failed statement of the file leaves the choice `refused`: no gate waits for it, as after any refused report. The
reconnect goes on. An aborted one ends quietly. A newer choice, another file or a further reconnect replaces the statement; a late
answer of the replaced one changes nothing. A choice the viewer makes while the file is unanswered, off included, is
posted once the file is answered: before that the proxy refuses it (409). If the file is then refused, a choice already replaced is
still `replaced` on the log line.

## Log

`[evt] reconnect: file <restated|refused>, subtitle choice <recorded|refused|replaced|none>`, once per reconnect when its outcome
is known. `refused` covers a request that failed. The choice is `none` when none was told in this file, whatever became of the file,
`refused` also when the file was refused and the choice therefore not said, and `replaced` when the viewer made another choice
before its answer; that choice has the ordinary log line of its report. A reconnect that a further one replaces, and an aborted
statement, write no such line. A statement that fails because its connection is lost is `refused`: at that moment nothing has replaced
it yet, and the reconnect that follows writes a line of its own.

## While another file is being opened

Nothing is restated: that file's own playback plan names it, and its subtitle choice is told when its tracks are known.

## Queued choices

Only the current choice is posted. One that another choice replaced before it was sent is dropped, after a reconnect and at any other
time: the proxy would hold it for as long as the next one takes.
