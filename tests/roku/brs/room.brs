' Holds a Roku's place in a room for tests/roku/brs-room.cjs, which speaks to it over a
' WebSocket: a line of JSON each way.
'
' Asked: {op: "join", url, name, code, password, plays}, {op: "watch", number, sharer, kind,
' full}, {op: "leave"}, and {op: "quit"}. Told: {event: "ready" | "welcome" | "refused" |
' "closed" | "stream" | "room" | "watch" | "config" | "picture" | "sound", ...}. The room and
' each watch are told again whenever they changed, a tenth of a second late at most. A
' picture goes as base64, and a stamp as its digits beside the eight bytes it was read from.

sub main(args as dynamic)
    input = ParseJson(ReadAsciiFile("pkg:/input.json"))
    port = CreateObject("roMessagePort")
    rig = {
        net: NetNew(port)
        socket: CreateObject("roWebSocket")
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
    }
    if not rig.net.Listen(input.addresses) then
        print "no socket"
        return
    end if
    for i = 1 to input.spares
        rig.net.spares.Push(CertSpare(rig.net.curve))
    end for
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
        if rig.room <> invalid then rig.room.Tick(rig.net.Now())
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
        end if
        m.Report(true)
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
            m.Tell({event: "watch", number: watch.number, state: watch.state, source: watch.source, unopened: counts.unopened, bytes: counts.bytes})
        end if
        ' The room let go of it.
        if watch.room = invalid then m.watches.Delete(number)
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
    m.Tell({event: "config", number: watch.number, layer: layer, text: text})
end sub

sub RigWatchPicture(watch as object, picture as object)
    data = picture.bytes.Slice(picture.at)
    m.Tell({event: "picture", number: watch.number, layer: picture.layer, key: picture.key, stamp: picture.stamp.ToStr(), raw: picture.bytes.Slice(0, 8).ToHexString(), data: data.ToBase64String()})
end sub

sub RigWatchSound(watch as object, sound as object)
    m.Tell({event: "sound", number: watch.number, stamp: sound.stamp.ToStr(), raw: sound.bytes.Slice(0, 8).ToHexString(), size: sound.bytes.Count() - sound.at})
end sub
