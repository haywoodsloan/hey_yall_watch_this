' The app without its screen: one Roku's place in a room, the screen share it shows, and
' the address its player reads that share from. components/Work.brs runs it on a thread of
' its own and passes what it tells on to the screen.
'
'     stage = StageNew(port, hears)
'     if stage.Start() then ...
'     stage.Join(url, origin, name, code, password)
'     loop: if type(message) = "roWebSocketEvent" then stage.Heard(message)
'           more = stage.Tick()
'
' Its holder hears StageTold(stage, told) whenever something the screen shows changed, a
' tenth of a second late at most. `told` is:
'
'   view      "idle", "joining", "room", "refused" (a join that came to nothing), or
'             "closed" (the place in the room is gone)
'   reason    the server's word for a refusal or a closing, or "unreachable" or "left"
'   code      the room's code
'   away      true while the server can't be reached and the room tries again. What plays
'             goes on: a stream comes from its sharer, not through the server.
'   people    the names of the others in the room
'   shares    how many of them share a screen
'   showing   which share is shown, from 1, or 0 for none
'   name      the name of whoever shares it
'   address   where the player reads it, or "" while there is nothing to play yet
'   width, height   its picture's size
'   pictures  how many pictures came so far
'
' A Roku shows one share at a time, with its sound: Roku's player plays one stream. The
' first share is shown, then the one after it when that ends, and Another steps through
' them.
'
' A share comes as its small picture first and its large one a moment later, and each is a
' program of its own to the player (feed.brs). The player would start twice, so the small
' one is only played once the large one is HOLD_MS late.

function StageNew(port as object, hears as object) as object
    return {
        port: port
        hears: hears
        net: NetNew(port)
        serve: ServeNew(port)
        room: invalid
        watch: invalid
        feed: invalid
        view: "idle"
        reason: ""
        code: ""
        sharers: []
        showing: 0
        address: ""
        width: 0
        height: 0
        layer: 0
        pending: invalid
        programs: 0
        revision: 0
        toldMark: ""
        sparedAt: 0
        toldAt: -100000000
        toldPictures: 0
        HOLD_MS: 1200
        Start: StageStart
        Join: StageJoin
        Leave: StageLeave
        Another: StageAnother
        Heard: StageHeard
        Tick: StageTick
        Show: StageShow
        Tell: StageTell
        RoomWelcomed: StageRoomWelcomed
        RoomRefused: StageRoomRefused
        RoomStream: StageRoomStream
        RoomClosed: StageRoomClosed
        WatchConfig: StageWatchConfig
        WatchPicture: StageWatchPicture
        WatchSound: StageWatchSound
        FeedProgram: StageFeedProgram
    }
end function

' Opens the sockets. False where the Roku gives none. `addresses` are the Roku's own, for
' a test that knows better.
function StageStart(addresses = invalid as dynamic) as boolean
    if not m.net.Listen(addresses) then return false
    return m.serve.Listen()
end function

' Joins room `code` on the server at `url`, as `name`. A password's keys take seconds.
sub StageJoin(url as string, origin as string, name as string, code as string, password = "" as string)
    if m.room <> invalid then m.Leave()
    m.view = "joining"
    m.reason = ""
    m.code = code
    m.revision = m.revision + 1
    m.Tell(true)
    m.room = RoomNew(m.net, m, url, name)
    m.room.origin = origin
    m.room.Join(code, password)
end sub

' Leaves the room, if the Roku is in one.
sub StageLeave()
    room = m.room
    if room = invalid then return
    m.room = invalid
    ' Its last words are no longer wanted.
    room.holder = StageDeaf()
    room.Leave()
    m.Show(0)
    m.sharers = []
    m.view = "idle"
    m.reason = ""
    m.revision = m.revision + 1
    m.Tell(true)
end sub

function StageDeaf() as object
    return {RoomWelcomed: StageNothing, RoomRefused: StageNothing, RoomStream: StageNothing, RoomClosed: StageNothing}
end function

sub StageNothing(a = invalid as dynamic, b = invalid as dynamic, c = invalid as dynamic, d = invalid as dynamic)
end sub

' Shows the share `by` places after the one shown, around the ends.
sub StageAnother(by as integer)
    count = m.sharers.Count()
    if count < 2 then return
    at = 0
    for i = 0 to count - 1
        if m.sharers[i] = m.showing then at = i
    end for
    at = (at + by) mod count
    if at < 0 then at = at + count
    m.Show(m.sharers[at])
end sub

' A WebSocket's event. True where it was the room's.
function StageHeard(event as object) as boolean
    if m.room = invalid then return false
    return m.room.Heard(event)
end function

' The thread's turn. True where the socket may hold more to read at once.
function StageTick() as boolean
    more = m.net.Read()
    m.net.Tick()
    now = m.net.Now()
    if m.room <> invalid then m.room.Tick(now)
    if m.feed <> invalid then m.feed.Tick(now)
    m.serve.Tick(now)
    held = m.pending
    if held <> invalid then
        if held.full or now - held.at >= m.HOLD_MS then
            m.pending = invalid
            m.address = m.serve.address + "/live-" + held.program.ToStr() + ".mkv"
            m.width = held.width
            m.height = held.height
            m.revision = m.revision + 1
        end if
    end if
    m.Tell(false)
    ' A connection's handshake uses up keys that take a second of arithmetic to make. They
    ' are made ahead while there is nothing to show, which is when nobody sees the wait.
    if m.showing = 0 and m.net.spares.Count() < 2 and now - m.sparedAt > 250 and m.view <> "joining" then
        m.net.spares.Push(CertSpare(m.net.curve))
        m.sparedAt = m.net.Now()
    end if
    return more
end function

' Shows `sharer`'s screen, or nothing for 0.
sub StageShow(sharer as integer)
    if sharer = m.showing then return
    if m.watch <> invalid and m.room <> invalid then m.room.Unwatch(m.watch.label)
    if m.feed <> invalid then m.feed.Close()
    m.serve.Show(invalid)
    m.watch = invalid
    m.feed = invalid
    m.pending = invalid
    m.address = ""
    m.width = 0
    m.height = 0
    m.showing = sharer
    m.revision = m.revision + 1
    if sharer = 0 or m.room = invalid then return
    m.feed = FeedNew(m)
    ' Its programs are numbered on from the last share's, so no address ever comes twice.
    m.feed.program = m.programs
    m.serve.Show(m.feed)
    m.watch = m.room.Watch(sharer, "screen", m)
end sub

' Tells the holder what the screen shows, where it changed.
sub StageTell(force as boolean)
    now = m.net.Now()
    if not force and now - m.toldAt < 100 then return
    room = m.room
    pictures = 0
    if m.feed <> invalid then pictures = m.feed.counts.pictures
    mark = m.revision.ToStr()
    if room <> invalid then mark = mark + " " + room.revision.ToStr()
    ' The count of pictures is told once a second: it says the stream is alive.
    if mark = m.toldMark and (pictures = m.toldPictures or now - m.toldAt < 1000) then return
    m.toldMark = mark
    m.toldAt = now
    m.toldPictures = pictures
    told = {view: m.view, reason: m.reason, code: m.code, away: false, people: [], shares: m.sharers.Count(), showing: 0, name: "", address: m.address, width: m.width, height: m.height, pictures: pictures}
    if room <> invalid then
        told.away = room.state = "away" or room.state = "returning"
        for each id in room.members
            other = room.members[id]
            if id <> room.me.ToStr() and IsText(other.name) then told.people.Push(other.name)
        end for
        for i = 0 to m.sharers.Count() - 1
            if m.sharers[i] = m.showing then told.showing = i + 1
        end for
        member = room.members[m.showing.ToStr()]
        if member <> invalid then
            if IsText(member.name) then told.name = member.name
        end if
    end if
    m.hears.StageTold(m, told)
end sub

sub StageRoomWelcomed(room as object, welcome as object)
    m.view = "room"
    m.code = room.code
    m.revision = m.revision + 1
end sub

sub StageRoomRefused(room as object, reason as string)
    m.room = invalid
    m.view = "refused"
    m.reason = reason
    m.revision = m.revision + 1
    m.Tell(true)
end sub

sub StageRoomStream(room as object, sharer as integer, kind as string, on as boolean)
    if kind <> "screen" then return
    kept = []
    for each id in m.sharers
        if id <> sharer then kept.Push(id)
    end for
    if on then kept.Push(sharer)
    after = 0
    if not on and sharer = m.showing then
        ' The one after it, or the first.
        for i = 0 to m.sharers.Count() - 1
            if m.sharers[i] = sharer and kept.Count() > 0 then after = kept[i mod kept.Count()]
        end for
    end if
    m.sharers = kept
    m.revision = m.revision + 1
    if not on and sharer = m.showing then
        ' The room let the watch go already.
        m.watch = invalid
        m.Show(after)
    else if on and m.showing = 0 then
        m.Show(sharer)
    end if
end sub

sub StageRoomClosed(room as object, reason as string)
    m.room = invalid
    m.watch = invalid
    m.Show(0)
    m.sharers = []
    m.view = "closed"
    m.reason = reason
    m.revision = m.revision + 1
    m.Tell(true)
end sub

sub StageWatchConfig(watch as object, layer as integer, config as object, text as string)
    if m.feed <> invalid and watch.sharer = m.showing then m.feed.Config(layer, config)
end sub

sub StageWatchPicture(watch as object, picture as object)
    if m.feed = invalid or watch.sharer <> m.showing then return
    m.layer = picture.layer
    m.feed.Picture(picture)
    ' The large picture, whether it began a program or carries the small one's on.
    if m.pending <> invalid and m.feed.layer = 1 then m.pending.full = true
end sub

sub StageWatchSound(watch as object, sound as object)
    if m.feed <> invalid and watch.sharer = m.showing then m.feed.Sound(sound, m.net.Now())
end sub

' The feed began a program with the picture in hand.
sub StageFeedProgram(feed as object, number as integer)
    m.programs = number
    size = feed.configs[m.layer.ToStr()]
    m.pending = {program: number, full: m.layer = 1, at: m.net.Now(), width: size.width, height: size.height}
    ' Whoever read the program before this one was let go by the feed. The player is told
    ' its new address in a moment, and until then it has none.
    if m.address <> "" then
        m.address = ""
        m.revision = m.revision + 1
    end if
end sub
