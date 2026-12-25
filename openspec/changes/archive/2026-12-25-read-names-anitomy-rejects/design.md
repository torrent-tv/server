# Design

`parseReleaseName` (`services/metadata/release-name.js`) calls `parseAnime`
once. The call is guarded: on an error the value is what `parseAnime("")`
returns, `undefined` in 0.0.35. The guard covers that call only, so an error of
our own code still shows. The defect is in the dependency at its pinned version;
this module is the one place that calls it.

The error is logged once per process with its message and without the name.
