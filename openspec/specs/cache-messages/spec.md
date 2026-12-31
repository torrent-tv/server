# cache-messages Specification

## Purpose

What the server and the thread that keeps its disk cache say to each other, and what a wrong message or a failed cache costs.

## Requirements

### Requirement: The server and its cache worker exchange events of the contract

The server SHALL ask its cache worker with `cache.get`, `cache.set` and `cache.close` from `/threads/main`. The worker SHALL answer each with one `cache.result` from `/threads/cache` whose `causationid` is the request's `id`.

#### Scenario: A value is kept and read (AC 7)
- **WHEN** a value is set and then asked for
- **THEN** each request has one answer, the second with the value, and every message passes the contract's check

### Requirement: A wrong message changes nothing and leaves nobody waiting

Each side SHALL check a message where it enters, and SHALL drop one that is no event, has a type it does not take, another sender or a wrong field, with one line `[contract] dropped`. The worker SHALL answer a wrong request whose `id` can be read with an `error`. The server SHALL end the request that a wrong answer names as a miss.

#### Scenario: A wrong request (AC 2.2)
- **WHEN** the worker gets one
- **THEN** one line is written, what the cache holds stays, the request is answered with an error when its id can be read, and the next request is answered

#### Scenario: A wrong answer (AC 2.2)
- **WHEN** the server gets one that names a request
- **THEN** one line is written, that request ends as a miss, and the others get their own answers

### Requirement: A cache that fails costs the viewer nothing

A failure of the cache SHALL be a miss or a value that is not kept. It SHALL NOT turn a provider's good answer into a refusal.

#### Scenario: The worker refuses everything (AC 7)
- **WHEN** every request is answered with an error while subtitles are searched for
- **THEN** the search gives what the provider found, and one line says that the cache is unavailable
