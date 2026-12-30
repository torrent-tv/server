## REMOVED Requirements

### Requirement: The server keeps no browser signal for a proxy without an open tunnel

**Reason**: The offer waits in the page's own store and is read when the proxy registers (`signalling-stores`, "An offer waits for its proxy").
**Migration**: The page logs `proxyConnected`.

### Requirement: The page sends its offer and candidates again when the proxy connects

**Reason**: Nothing is sent again: the offer stands in the store until the page is connected.
**Migration**: None.
