"""Hey Y'all Watch This: the room server.

Serves the static site, room signaling and the media relay from one process. It never reads a
stream: everything the relay forwards is sealed end to end by the members' browsers.
"""
