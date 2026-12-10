# Grimpyre updates

Game files for the Grimpyre desktop app (formerly Ashenvale). The app checks `version.json` here when it starts
and downloads only the files that changed. Nothing in this repository needs to be edited by hand.


`server/` holds the game server code. The dedicated server on the VPS downloads it from here and updates itself.
