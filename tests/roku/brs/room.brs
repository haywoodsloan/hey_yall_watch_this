' Holds a Roku's place in a room for tests/roku/brs-room.cjs, which speaks to it over a
' WebSocket: a line of JSON each way.
'
' Asked: {op: "join", url, name, code, password, plays, lost}, {op: "watch", number, sharer, kind,
' full, play}, {op: "report"}, {op: "leave"}, and {op: "quit"}. Told: {event: "ready" |
' "welcome" | "refused" | "closed" | "stream" | "room" | "watch" | "config" | "picture" |
' "sound" | "program" | "ways" | "reported", ...}. The room and each watch are told again
' whenever they changed, a tenth of a second late at most, and all of them when asked to
' report, with how each member is reached ("direct", "relayed", or "none") and this Roku's
' own addresses from outside. A picture goes as base64, and a stamp as its digits beside the
' eight bytes it was read from.
'
' A watch asked to `play` is also made a stream for a player (feed.brs) at an address on
' this machine (serve.brs), which each "program" tells. Its pictures are told by their size
' alone.

sub main(args as dynamic)
    input = ParseJson(ReadAsciiFile("pkg:/input.json"))
    port = CreateObject("roMessagePort")
    rig = {
        net: NetNew(port)
        socket: CreateObject("roWebSocket")
        serve: ServeNew(port)
        control: -1
        room: invalid
        watches: {}
        revision: -1
        toldAt: 0
        Tell: RigTell
        Asked: RigAsked
        Report: RigReport
        RoomWelcomed: RigRoomWelcomed
        RoomRefused: RigRoomRefused
        RoomStream: RigRoomStream
        RoomClosed: RigRoomClosed
        WatchConfig: RigWatchConfig
        WatchPicture: RigWatchPicture
        WatchSound: RigWatchSound
        FeedProgram: RigFeedProgram
    }
    if not rig.net.Listen(input.addresses) or not rig.serve.Listen() then
        print "no socket"
        return
    end if
    for i = 1 to input.spares
        rig.net.spares.Push(CertSpare(rig.net.curve))
    end for
    ' A Roku from before it asked a STUN server anything.
    if input.seek = false then rig.net.Seek = RigNoSeek
    ' A Roku from before it took a relay address.
    if input.relay = false then rig.net.turn.Use = RigNoUse
    ' One that asks for its relay address and its channels again more often.
    if input.hurry <> invalid then
        rig.net.turn.RENEW_MS = input.hurry.renew
        rig.net.turn.REBIND_MS = input.hurry.rebind
    end if
    rig.socket.SetMessagePort(port)
    rig.socket.SetUrl(input.control)
    rig.control = rig.socket.GetSocketId()
    rig.socket.Open(0)
    more = false
    while true
        if more then
            message = port.GetMessage()
        else
            message = Wait(5, port)
        end if
        if type(message) = "roWebSocketEvent" then
            if message.GetSocketId() = rig.control then
                kind = message.GetType()
                if kind = 1 then
                    rig.Tell({event: "ready"})
                else if kind = 5 then
                    asked = ParseJson(message.GetInfo().Text)
                    if asked.op = "quit" then exit while
                    rig.Asked(asked)
                else if kind = 2 or kind = 3 then
                    exit while
                end if
            else if rig.room <> invalid then
                rig.room.Heard(message)
            end if
        end if
        more = rig.net.Read()
        rig.net.Tick()
        now = rig.net.Now()
        if rig.room <> invalid then rig.room.Tick(now)
        for each number in rig.watches
            feed = rig.watches[number].feed
            if feed <> invalid then feed.Tick(now)
        end for
        rig.serve.Tick(now)
        rig.Report(false)
    end while
    rig.socket.Close()
end sub

sub RigTell(told as object)
    m.socket.Send(FormatJson(told))
end sub

sub RigAsked(asked as object)
    op = asked.op
    if op = "join" then
        m.room = RoomNew(m.net, m, asked.url, asked.name, asked.plays)
        ' One that gives a lost server up sooner.
        if asked.lost <> invalid then
            if asked.lost.grace <> invalid then m.room.GRACE_MS = asked.lost.grace
            if asked.lost.gone <> invalid then m.room.GONE_MS = asked.lost.gone
        end if
        m.room.Join(asked.code, asked.password)
    else if m.room = invalid then
        return
    else if op = "watch" then
        m.Report(true)
        watch = m.room.Watch(asked.sharer, asked.kind, m, asked.full)
        if watch.number = invalid then
            watch.number = asked.number
            watch.told = ""
            m.watches[asked.number.ToStr()] = watch
            if asked.play = true then
                watch.feed = FeedNew(m)
                watch.feed.number = asked.number
                m.serve.Show(watch.feed)
            end if
        end if
        m.Report(true)
    else if op = "report" then
        for each number in m.watches
            m.watches[number].told = ""
        end for
        m.Report(true)
        ways = {}
        for each name in m.room.pairs
            way = "none"
            pair = m.room.pairs[name]
            if pair <> invalid then
                if pair.peer <> invalid then
                    chosen = pair.peer.ice.selected
                    if chosen <> invalid then
                        way = "direct"
                        if chosen.via then way = "relayed"
                    end if
                end if
            end if
            ways[name] = way
        end for
        m.Tell({event: "ways", ways: ways, relay: m.net.relayed, reflexive: m.net.reflexive})
        m.Tell({event: "reported"})
    else if op = "leave" then
        m.room.Leave()
    end if
end sub

' Tells the test what changed in the room and in each watch.
sub RigReport(force as boolean)
    now = m.net.Now()
    if not force and now - m.toldAt < 100 then return
    m.toldAt = now
    room = m.room
    if room = invalid then return
    if room.revision <> m.revision then
        m.revision = room.revision
        m.Tell({event: "room", state: room.state, me: room.me, owner: room.owner, current: room.current, members: room.members})
    end if
    for each number in m.watches.Keys()
        watch = m.watches[number]
        counts = watch.counts
        mark = watch.state + " " + watch.source.ToStr() + " " + counts.unopened.ToStr()
        if mark <> watch.told then
            watch.told = mark
            told = {event: "watch", number: watch.number, state: watch.state, source: watch.source, unopened: counts.unopened, bytes: counts.bytes}
            if watch.feed <> invalid then told.feed = watch.feed.counts
            m.Tell(told)
        end if
        ' The room let go of it.
        if watch.room = invalid then
            if watch.feed <> invalid then watch.feed.Close()
            m.watches.Delete(number)
        end if
    end for
end sub

sub RigRoomWelcomed(room as object, welcome as object)
    m.Report(true)
    m.Tell({event: "welcome", welcome: welcome})
end sub

sub RigRoomRefused(room as object, reason as string)
    m.Tell({event: "refused", reason: reason})
end sub

sub RigRoomStream(room as object, sharer as integer, kind as string, on as boolean)
    m.Report(true)
    m.Tell({event: "stream", sharer: sharer, kind: kind, on: on})
end sub

sub RigRoomClosed(room as object, reason as string)
    m.Report(true)
    m.Tell({event: "closed", reason: reason})
end sub

sub RigWatchConfig(watch as object, layer as integer, config as object, text as string)
    if watch.feed <> invalid then watch.feed.Config(layer, config)
    m.Tell({event: "config", number: watch.number, layer: layer, text: text})
end sub

sub RigWatchPicture(watch as object, picture as object)
    told = {event: "picture", number: watch.number, layer: picture.layer, key: picture.key, stamp: picture.stamp.ToStr(), raw: picture.bytes.Slice(0, 8).ToHexString(), size: picture.bytes.Count() - picture.at}
    if watch.feed <> invalid then
        watch.feed.Picture(picture)
    else
        told.data = picture.bytes.Slice(picture.at).ToBase64String()
    end if
    m.Tell(told)
end sub

sub RigWatchSound(watch as object, sound as object)
    if watch.feed <> invalid then watch.feed.Sound(sound, m.net.Now())
    m.Tell({event: "sound", number: watch.number, stamp: sound.stamp.ToStr(), raw: sound.bytes.Slice(0, 8).ToHexString(), size: sound.bytes.Count() - sound.at})
end sub

sub RigFeedProgram(feed as object, number as integer)
    m.Tell({event: "program", number: feed.number, program: number, address: m.serve.address + "/live-" + number.ToStr() + ".mkv"})
end sub

sub RigNoSeek(servers as dynamic)
end sub

sub RigNoUse(name as string, user as string, secret as string)
end sub
