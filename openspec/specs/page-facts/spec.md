# page-facts Specification

## Purpose

The names of the events by which the parts of the page talk.

## Requirements

### Requirement: The registry has the page's events and no other

Each event the page dispatches or listens to SHALL have its name in `public/shared/events.js`. An event of the registry SHALL be dispatched by the page and heard by it or, where the registry's tests say so, by a test.

#### Scenario: An event without a name (AC 7)
- **WHEN** the page's code dispatches or hears an event by a constant the registry lacks
- **THEN** a test names it

#### Scenario: A dead name (AC 7)
- **WHEN** the registry has an event that nobody dispatches or nobody hears
- **THEN** a test names it
