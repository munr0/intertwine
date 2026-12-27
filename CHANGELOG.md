# Change Log

## Unreleased

First version.

- A commit graph of trunk, your branch, and only the branches that share unmerged commits with it
- Each commit shows whether it is pushed, local only or remote only
- After a rebase, what is still on the remote stays in view: old copies in one row, and anything a teammate added
- Updates within a second of a Git command, with animations that follow each commit through a rebase
- Its own tab in the side bar, which also opens when you run a Git command in the terminal
- **Toggle Focus Mode** (<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>G</kbd>) for just the graph and a terminal
- A branch dropdown, with **Stash & Switch** when changes are in the way
- Quiet background fetches, which never ask for a password
