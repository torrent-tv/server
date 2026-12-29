# viewing-advice Specification delta

## ADDED Requirements

### Requirement: The page acts on a playback plan that refuses the file

The page SHALL keep from the playback plan `cannotServe`, when it is a text that is not empty, and `mediaInfoForOffer`, when it is an object;
any other value of either SHALL count as absent. When the plan has `cannotServe`, the page SHALL start no session on that proxy, SHALL exclude it
for the viewing, and SHALL ask the server once which proxies can serve the file, with that `mediaInfoForOffer`. It SHALL open the file on one of them that has not refused;
with none, or when none of those can be connected, it SHALL show the text for no capacity, with Retry. A refusal is an answer of the proxy and no lost connection: this SHALL hold also when the file is opened again by a reconnect, which SHALL then end
without a further attempt, and for a torrent that no proxy takes there. The requirement "A proxy that refused a film is not chosen for it again" holds for a refusal in a plan too. When the viewer has left the file before the server has answered, the refusal SHALL have no further effect: the connection stays and nothing is opened or shown. The same SHALL hold when the viewer leaves while the next proxy is being connected, after a refusal or by a reconnect after a lost connection. The `mediaInfoForOffer` of a plan that serves SHALL be what the page asks the pool with when the
proxy refuses later.

#### Scenario: Another proxy can serve the file (AC 3.4)
- **GIVEN** two proxies, and a plan of the first with `cannotServe` and `mediaInfoForOffer`
- **WHEN** the viewer opens the file
- **THEN** `POST /api/proxy-clients/can-serve` is sent once with that description, no session starts on the first proxy, and the file opens on the second

#### Scenario: No other proxy can serve it (AC 3.4)
- **GIVEN** the same plan and a pool that names no other proxy
- **WHEN** the viewer opens the file
- **THEN** the text for no capacity is shown with Retry, and no session starts

#### Scenario: A refusal during playback (AC 3.4)
- **GIVEN** a plan that serves the file, with `mediaInfoForOffer`, and a second proxy that can serve it
- **WHEN** a progress answer is `409` with `outcome: "no-capacity"`
- **THEN** the pool is asked with that description and the viewer is moved to the second proxy at their place

#### Scenario: A file name that states a resolution (AC 3.4)
- **GIVEN** two proxies that the server names for the resolution in the file name, and a first one that refuses in its plan, or in a second run during playback
- **WHEN** the viewer opens the file
- **THEN** the first proxy is asked for one plan and the file opens on the second; when that one refuses too, the text for no capacity is shown with Retry

#### Scenario: The other proxy cannot be connected (AC 3.4)
- **GIVEN** a first proxy that refuses in its plan, and a second that the pool names and that has gone when the page connects
- **WHEN** the viewer opens the file
- **THEN** the text for no capacity is shown with Retry

#### Scenario: The viewer leaves while the pool is asked (AC 3.4)
- **GIVEN** a plan with `cannotServe`, and the question to the pool without an answer
- **WHEN** the viewer leaves the film, or in a second run picks another file, and the answer then names the second proxy
- **THEN** the connection to the first proxy is not closed for that answer, the file that was left is not opened, and no error is shown

#### Scenario: The viewer leaves while the next proxy is being connected (AC 3.4)
- **GIVEN** a first proxy that has refused, and a connection to the second under way
- **WHEN** the viewer leaves the film, and that connection then fails
- **THEN** no error is shown, and no Retry is armed for the file that was left

#### Scenario: Another file while the page reconnects (AC 3.4)
- **GIVEN** a connection lost while a file is opened, and the next connection under way
- **WHEN** the viewer picks another file, and that connection is then made
- **THEN** only the picked file is opened; no session of the one that was left is started

#### Scenario: A refusal while the page reconnects (AC 3.4)
- **GIVEN** a connection lost while a file is opened, or, in a second run, with a player that has to be rebuilt, and a proxy that then refuses in its plan
- **WHEN** the pool names no other proxy; in a further run it names one that cannot be connected; in a further run every proxy refuses the registration
- **THEN** the text for no capacity is shown with Retry, not the one for a lost connection; no proxy that has refused is asked again, and the reconnect makes no further attempt

#### Scenario: Values that are none (AC 3.4)
- **WHEN** the plan has `cannotServe: 5` or `""`, or `mediaInfoForOffer: "x"` or an array
- **THEN** the file opens on that proxy as without them, and a later refusal asks the pool nothing
