## ADDED Requirements

### Requirement: Numeric visibility is observed at the waiting overlay

The opt-in actual trace SHALL retain the overlay's estimate revision,
deadline, raw seconds, formatted label and observed DOM visibility when an
estimate is shown. It SHALL retain when the overlay clears the number or
does not show one. The canonical frame mark SHALL identify a render that
occurred after the frame. Observed DOM visibility SHALL carry no claim of
paint.

#### Scenario: A later confirmation exposes a late display

- **GIVEN** the overlay displays a subsecond number after the candidate frame
- **WHEN** the second callback confirms that earlier frame
- **THEN** the trace retains the render and records its late disposition.
