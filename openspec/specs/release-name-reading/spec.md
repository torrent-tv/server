# release-name-reading Specification

## Purpose

The server reads release names with parsers it did not write. This capability states what a name that one of them fails on does
to the request that holds it.

## Requirements

### Requirement: No release name fails a request

The server SHALL read a release name on which one of its parsers fails from
the evidence of the others.

#### Scenario: A name anitomy throws on
- **WHEN** an identify request names a file `&a.mkv` beside an ordinary one
- **THEN** the request is answered, and the ordinary name is read as before
