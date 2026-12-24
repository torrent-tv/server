# Design

`toggle()` asks the opening rule (`subtitleStartChoice`) which track to turn on, after the key of the last choice. Two facts are missing
there:

1. Turning subtitles off makes off the remembered choice, so the rule can no longer name the track the file opened with, and the key
   turns on the first menu entry. `SubtitlePlayback` keeps which menu entry the file opened with; the key asks for it before the rule.
2. Only `select()` records the key of the last choice, so a track picked in the browser's own controls is not it. `#recordChoice`, the
   one place both ways go through, records it.

The rule itself is still asked while no track has been shown yet, when the key is pressed before the file's tracks have loaded.
