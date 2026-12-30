# Record terminal allocation refusals in browser delivery evidence

The first paired field run for torrent-tv/meta#600 recorded an allocation
refusal before a media item existed but did not record the cut that locates
that refusal in an offline replay. Record the terminal attempt without changing
the viewer's recovery, allocation readiness or playback.
