# provider-waits Specification

## Purpose

How long the server leaves a metadata or subtitle provider alone when the provider states a wait.

## Requirements

### Requirement: A wait stated by a provider lasts at most 24 hours

The server SHALL read every wait a metadata or subtitle provider states (`Retry-After` in seconds or as a date, the rate reset headers,
`reset_time_utc`) through one function, and SHALL ask the provider again no later than 24 hours after the answer. A value that is empty,
negative, infinite or unreadable SHALL count as not stated.

#### Scenario: A long wait in seconds (AC1)
- **GIVEN** a `429` with `Retry-After: 1000000000` from any provider
- **WHEN** 24 hours have passed
- **THEN** the next request reaches the provider, and none did before

#### Scenario: A date far ahead (AC1)
- **GIVEN** a `429` whose `Retry-After` is a date in the year 9999
- **THEN** the provider is asked again after 24 hours

#### Scenario: A download quota (AC1)
- **GIVEN** an answer of OpenSubtitles, 200 with no downloads left or 406, whose `reset_time_utc` is in the year 9999
- **THEN** a download is asked for again after 24 hours

#### Scenario: Ordinary waits (AC2)
- **GIVEN** a `429` that states 60 seconds, or a date 30 seconds ahead
- **THEN** the provider is asked again after that time

#### Scenario: Nothing readable stated (AC2)
- **GIVEN** a `429` with no `Retry-After`, or one that is not a number of seconds or a date
- **THEN** the pause is the one the server has for an answer that states none

### Requirement: A shortened wait is logged

The server SHALL write one log line when it shortens a stated wait, with the provider, the stated and the applied number of seconds. It SHALL
write none for an answer that pauses nothing.

#### Scenario: A shortened wait (AC3)
- **GIVEN** `Retry-After: 1000000000` from TMDB
- **THEN** a `[provider]` line states 1000000000 and 86400 seconds

#### Scenario: A reset that is not applied (AC3)
- **GIVEN** a refused answer other than the download quota of OpenSubtitles, whose body has `reset_time_utc` in the year 9999
- **THEN** no such line is written

#### Scenario: A wait that is kept (AC2)
- **GIVEN** `Retry-After: 60`
- **THEN** no such line is written
