' A Roku's place in a room: the signaling socket, the room's keys, and the one connection it
' shares with each member it takes a stream from (web/js/room.js, room-keys.js, and
' engine/peers.js are the page's, and tv/roku/ref/room.mjs is this file in JavaScript). A
' Roku only watches: it joins a room someone else made, is handed the keys, and never
' shares, forwards, or runs the room.
'
' Its holder hears of it: RoomWelcomed(room, welcome), RoomRefused(room, reason) for a join
' that came to nothing, RoomStream(room, sharer, kind, on) when a stream starts or stops,
' and RoomClosed(room, reason) when the place in the room is gone. The holder's thread hands
' the room its socket's events and the time:
'
'     if type(message) = "roWebSocketEvent" then room.Heard(message)
'     more = net.Read()
'     net.Tick()
'     room.Tick(net.Now())
'
' A socket that drops without the server's refusal is opened again, as the page's is
' (web/js/net/signaling.js): after a quarter of a second, then twice as long each time up to
' four. The server holds the place for 30 s, and the hello asks for it back with the token
' from the last welcome, so the Roku keeps its number, its connections, and its streams,
' which never needed the socket. Later than that, or where the server says the place is
' gone, it joins afresh as a new member: everything of the old place is let go, and the
' holder hears each stream end and begin again. After two minutes away the room is closed.
'
' The numbers are the site's. server/hywt/protocol.py's, as web/js/net/protocol.js mirrors
' them: version 4, a ping every 2 s, and a socket silent for 10 s is gone. room-keys.js's: a
' member without keys asks for them every 2 s, and one whose keys open nothing at most every
' 6 s. peers.js's: a connection has 7 s to form, and a pair that failed waits 15 s before
' the next try, then twice as long each time, up to 60 s.

' `url` is the server's signaling address (ws or wss), and `plays` says what this model
' plays besides H.264 at up to 1080p: {av1, hevc, large}. The server takes a socket only
' from the site's own pages, by the Origin a browser states. The app is the site's too, so
' its holder sets `origin` to the site's address before joining.
function RoomNew(net as object, holder as object, url as string, name as string, plays = invalid as dynamic) as object
    if plays = invalid then plays = {}
    return {
        net: net
        holder: holder
        url: url
        origin: ""
        name: name
        plays: plays
        identity: invalid
        state: "idle"
        socket: invalid
        socketId: -1
        up: false
        me: 0
        owner: 0
        code: ""
        ice: []
        members: {}
        streams: {}
        kex: OpenKex()
        auth: ""
        secrets: {}
        current: ""
        pairs: {}
        blocked: {}
        watches: {}
        serial: 0
        revision: 0
        refused: ""
        token: ""
        resuming: false
        lostAt: -1
        attempt: 0
        retryAt: 0
        ' How long after the socket was lost the place is still asked for (the server's 30 s
        ' and a little), how long until the room is given up, and how long a socket has to
        ' open and be welcomed.
        GRACE_MS: 35000
        GONE_MS: 120000
        CONNECT_MS: 8000
        since: 0
        heardAt: 0
        pingedAt: 0
        requestedAt: 0
        repairedAt: -100000000
        ticked: 0
        Join: RoomJoin
        Connect: RoomConnect
        Send: RoomSend
        Leave: RoomLeave
        Closed: RoomClosed
        Ended: RoomEnded
        Lost: RoomLost
        Heard: RoomHeard
        Receive: RoomReceive
        Welcomed: RoomWelcomed
        Returned: RoomReturned
        Gone: RoomGone
        Stream: RoomStream
        Keyed: RoomKeyed
        Repair: RoomRepair
        Watch: RoomWatch
        Unwatch: RoomUnwatch
        Tick: RoomTick
        Reachable: RoomReachable
        Ensure: RoomEnsure
        Open: RoomOpen
        Make: RoomMake
        Drop: RoomDrop
        Signal: RoomSignal
        Signalled: RoomSignalled
        PeerState: RoomPeerState
        PeerChannel: RoomPeerChannel
        NetFound: RoomNetFound
    }
end function

' Joins room `code`. A password's keys take seconds to make, and this thread does nothing
' else meanwhile, so they are made before the socket opens.
sub RoomJoin(code as string, password = "" as string)
    if m.identity = invalid then m.identity = NewIdentity(m.net.curve)
    m.auth = ""
    m.kex = OpenKex()
    if password <> "" then
        secret = PasswordKeys(password, code)
        m.auth = secret.auth
        m.kex = secret.kex
    end if
    m.code = code
    m.state = "joining"
    m.token = ""
    m.resuming = false
    m.lostAt = -1
    m.attempt = 0
    m.Connect()
end sub

' Opens a socket to the server. Its hello goes once it is open (RoomHeard).
sub RoomConnect()
    m.refused = ""
    m.up = false
    m.since = m.net.Now()
    m.socket = CreateObject("roWebSocket")
    m.socket.SetMessagePort(m.net.port)
    if LCase(Left(m.url, 4)) = "wss:" then m.socket.SetCertificatesFile("common:/certs/ca-bundle.crt")
    m.socket.SetUrl(m.url)
    if m.origin <> "" then m.socket.AddHeader("Origin", m.origin)
    m.socketId = m.socket.GetSocketId()
    m.socket.Open(0)
end sub

' Sends the server a message. `session` is a connection's number, which goes in as the
' digits it came as: a number that large is not trusted to survive being one here.
function RoomSend(message as object, session = "" as string) as boolean
    if m.socket = invalid or not m.up then return false
    text = FormatJson(message)
    if session <> "" then text = Left(text, Len(text) - 1) + "," + Chr(34) + "session" + Chr(34) + ":" + session + "}"
    m.socket.Send(text)
    return true
end function

sub RoomLeave()
    socket = m.socket
    if m.Send({"type": "leave"}) then socket.Close(4001, "")
    m.Closed("left")
end sub

sub RoomClosed(reason as string)
    if m.state = "closed" or m.state = "idle" then return
    joining = m.state = "joining"
    m.state = "closed"
    m.socket = invalid
    m.socketId = -1
    m.up = false
    m.net.hears = invalid
    m.net.Seek(invalid)
    for each key in m.watches.Keys()
        m.Unwatch(key)
    end for
    for each name in m.pairs.Keys()
        pair = m.pairs[name]
        if pair <> invalid then m.Drop(pair, false, true)
    end for
    m.revision = m.revision + 1
    if joining then
        m.holder.RoomRefused(m, reason)
    else
        m.holder.RoomClosed(m, reason)
    end if
end sub

' An event of a WebSocket. True where it was this room's.
function RoomHeard(event as object) as boolean
    if m.socket = invalid then return false
    if event.GetSocketId() <> m.socketId then return false
    kind = event.GetType()
    now = m.net.Now()
    if kind = 1 then
        m.up = true
        m.heardAt = now
        m.pingedAt = now
        ' A Roku plays H.264 alone, unless `plays` says its model does more.
        hello = {"type": "join", v: 4, room: m.code, name: m.name, pub: m.identity.pub, tv: true}
        ' The place held, or a new one, which a room with a password wants its proof for.
        if m.resuming and m.token <> "" then
            hello.resume = m.token
        else if m.auth <> "" then
            hello.auth = m.auth
        end if
        if not Yes(m.plays.av1) then hello.no_av1 = true
        if not Yes(m.plays.hevc) then hello.no_hevc = true
        if not Yes(m.plays.large) then hello.no_1440 = true
        m.Send(hello)
    else if kind = 5 then
        text = event.GetInfo().Text
        if not IsText(text) then return true
        message = ParseJson(text)
        m.heardAt = now
        if not IsMap(message) then return true
        if IsText(message["type"]) then m.Receive(message, text)
    else if kind = 2 or kind = 3 then
        m.Ended()
    end if
    return true
end function

' The socket ended. The server's refusal settles it, and anything else is tried again.
sub RoomEnded()
    reason = m.refused
    m.refused = ""
    if m.state = "joining" then
        if reason = "" then reason = "unreachable"
        m.Closed(reason)
    else if reason = "resume_expired" and m.resuming then
        ' The place is gone but the room may not be: joined again as a new member.
        m.resuming = false
        m.state = "returning"
        m.Connect()
    else if reason <> "" then
        m.Closed(reason)
    else
        m.Lost()
    end if
end sub

' The socket is gone, with no word from the server on why. Another is opened in a moment.
sub RoomLost()
    now = m.net.Now()
    m.socket = invalid
    m.socketId = -1
    m.up = false
    if m.lostAt < 0 then m.lostAt = now
    ' Past the server's grace the place is gone, so a later return joins afresh.
    if now - m.lostAt > m.GRACE_MS then m.resuming = false
    if now - m.lostAt > m.GONE_MS then
        m.Closed("unreachable")
        return
    end if
    waits = [250, 500, 1000, 2000, 4000]
    wait = waits[4]
    if m.attempt < 4 then wait = waits[m.attempt]
    m.attempt = m.attempt + 1
    m.retryAt = now + wait
    m.state = "away"
    m.revision = m.revision + 1
end sub

' A message from the server. `text` is the message as it came.
sub RoomReceive(message as object, text as string)
    kind = message["type"]
    if kind = "welcome" then
        if m.state = "returning" then
            m.Returned(message)
        else
            m.Welcomed(message)
        end if
        return
    end if
    if kind = "error" then
        if Yes(message.fatal) then
            m.refused = "unreachable"
            if IsText(message.reason) then m.refused = message.reason
        end if
        return
    end if
    if m.state <> "open" then return
    if kind = "member_joined" then
        if not IsMap(message.member) then return
        id = Whole(message.member.id)
        if id < 1 then return
        m.members[id.ToStr()] = message.member
        m.revision = m.revision + 1
    else if kind = "member_renamed" then
        member = m.members[Whole(message.id).ToStr()]
        if member = invalid or not IsText(message.name) then return
        member.name = message.name
        m.revision = m.revision + 1
    else if kind = "member_left" then
        id = Whole(message.id)
        if id < 1 then return
        m.Gone(id)
    else if kind = "room" then
        owner = Whole(message.owner)
        ' What the last owner sent a member without keys no longer counts.
        if owner <> m.owner and m.current = "" then m.requestedAt = -100000000
        m.owner = owner
        m.revision = m.revision + 1
    else if kind = "stream" then
        sharer = Whole(message.sharer)
        if sharer < 1 or not IsText(message.kind) then return
        m.Stream(sharer, message.kind, Yes(message.on))
    else if kind = "key" then
        if IsText(message.box) then m.Keyed(Whole(message.from), message.box)
    else if kind = "peer_signal" then
        from = Whole(message.from)
        if from < 1 or not IsText(message.signal) then return
        session = ""
        found = CreateObject("roRegex", Chr(34) + "session" + Chr(34) + ":(\d+)", "").Match(text)
        if found.Count() = 2 then session = found[1]
        sdp = ""
        if IsMap(message.description) then
            if IsText(message.description.sdp) then sdp = message.description.sdp
        end if
        line = ""
        if IsMap(message.candidate) then
            if IsText(message.candidate.candidate) then line = message.candidate.candidate
        end if
        m.Signalled(from, message.signal, session, sdp, line)
    else if kind = "media_signal" then
        from = Whole(message.from)
        sharer = Whole(message.sharer)
        if from < 1 or sharer < 1 then return
        if not IsText(message.kind) or not IsText(message.signal) then return
        watch = m.watches[sharer.ToStr() + ":" + message.kind]
        if watch <> invalid then
            via = []
            if IsList(message.via) then
                for each id in message.via
                    if Whole(id) > 0 then via.Push(Whole(id))
                end for
            end if
            watch.Signalled(from, message.signal, via)
        else if message.signal = "ask" then
            ' Nobody gets a stream from a Roku.
            m.Send({"type": "media_signal", sharer: sharer, kind: message.kind, "to": from, signal: "relay"})
        end if
    end if
end sub

' A member left the room: its connection and its streams go with it.
sub RoomGone(id as integer)
    name = id.ToStr()
    m.members.Delete(name)
    m.revision = m.revision + 1
    pair = m.pairs[name]
    if pair <> invalid then m.Drop(pair, false, true)
    for each key in m.streams.Keys()
        parts = key.Split(":")
        if parts[0] = name then m.Stream(id, parts[1], false)
    end for
end sub

' The welcome on a socket opened after one was lost.
sub RoomReturned(welcome as object)
    me = Whole(welcome.id)
    if me < 1 or not IsText(welcome.room) or not IsList(welcome.members) then return
    if not Yes(welcome.resumed) or me <> m.me then
        ' A new place. Nothing of the old one holds: the others know this Roku by another
        ' number, and its keys were sealed for the old one.
        for each key in m.streams.Keys()
            parts = key.Split(":")
            m.Stream(parts[0].ToInt(), parts[1], false)
        end for
        for each name in m.pairs.Keys()
            pair = m.pairs[name]
            if pair <> invalid then m.Drop(pair, false, true)
        end for
        m.pairs = {}
        m.blocked = {}
        m.secrets = {}
        m.current = ""
        m.state = "joining"
        m.Welcomed(welcome)
        return
    end if
    ' The same place. What changed while this Roku was away is in the welcome.
    m.state = "open"
    m.resuming = true
    m.lostAt = -1
    m.attempt = 0
    if IsText(welcome.resume) then m.token = welcome.resume
    m.owner = Whole(welcome.owner)
    if IsList(welcome.ice) then m.ice = welcome.ice
    m.net.Seek(m.ice)
    present = {}
    for each member in welcome.members
        if IsMap(member) then
            if Whole(member.id) > 0 then present[Whole(member.id).ToStr()] = member
        end if
    end for
    for each name in m.members.Keys()
        if not present.DoesExist(name) then m.Gone(name.ToInt())
    end for
    m.members = present
    shared = {}
    if IsList(welcome.streams) then
        for each stream in welcome.streams
            if IsMap(stream) then
                if Whole(stream.sharer) > 0 and IsText(stream.kind) then shared[Whole(stream.sharer).ToStr() + ":" + stream.kind] = true
            end if
        end for
    end if
    for each key in m.streams.Keys()
        parts = key.Split(":")
        if not shared.DoesExist(key) then m.Stream(parts[0].ToInt(), parts[1], false)
    end for
    for each key in shared
        parts = key.Split(":")
        m.Stream(parts[0].ToInt(), parts[1], true)
    end for
    ' One ask for the keys, in case a new one was sent while nothing reached this Roku.
    m.requestedAt = m.net.Now()
    if m.owner > 0 and m.owner <> m.me then m.Send({"type": "key_request"})
    m.revision = m.revision + 1
end sub

sub RoomWelcomed(welcome as object)
    if m.state <> "joining" then return
    me = Whole(welcome.id)
    if me < 1 or not IsText(welcome.room) or not IsList(welcome.members) then return
    m.state = "open"
    m.resuming = true
    m.lostAt = -1
    m.attempt = 0
    m.token = ""
    if IsText(welcome.resume) then m.token = welcome.resume
    m.me = me
    m.code = welcome.room
    m.owner = Whole(welcome.owner)
    m.ice = []
    if IsList(welcome.ice) then m.ice = welcome.ice
    ' The room's STUN server says what address this Roku has from outside its home.
    m.net.hears = m
    m.net.Seek(m.ice)
    m.members = {}
    for each member in welcome.members
        if IsMap(member) then
            if Whole(member.id) > 0 then m.members[Whole(member.id).ToStr()] = member
        end if
    end for
    ' The owner sends the keys unasked. Asking starts only if they are late.
    m.requestedAt = m.net.Now()
    m.revision = m.revision + 1
    m.holder.RoomWelcomed(m, welcome)
    if IsList(welcome.streams) then
        for each stream in welcome.streams
            if IsMap(stream) then
                if Whole(stream.sharer) > 0 and IsText(stream.kind) then m.Stream(Whole(stream.sharer), stream.kind, true)
            end if
        end for
    end if
end sub

sub RoomStream(sharer as integer, kind as string, on as boolean)
    key = sharer.ToStr() + ":" + kind
    if on = m.streams.DoesExist(key) or sharer = m.me then return
    if on then
        m.streams[key] = true
    else
        m.streams.Delete(key)
        m.Unwatch(key)
    end if
    m.holder.RoomStream(m, sharer, kind, on)
end sub

' A key box from member `from`. A member takes the keys only from the room's owner.
sub RoomKeyed(from as integer, text as string)
    sender = m.members[from.ToStr()]
    if sender = invalid or from <> m.owner then return
    if not IsText(sender.pub) then return
    payload = OpenBox(m.net.curve, m.identity, sender.pub, m.code, from.ToStr(), m.me.ToStr(), m.kex, m.secrets, text)
    if payload = invalid then return
    ' The last three a box names are kept (KEPT_SECRETS in keys.js).
    secrets = {}
    first = payload.order.Count() - 3
    if first < 0 then first = 0
    for i = first to payload.order.Count() - 1
        id = payload.order[i]
        if id <> "0" then secrets[id] = payload.keys[id]
    end for
    if payload.current = "" or not secrets.DoesExist(payload.current) then return
    if payload.kex <> invalid then
        if payload.kex.Count() = 32 then m.kex = payload.kex
    end if
    m.secrets = secrets
    m.current = payload.current
    m.revision = m.revision + 1
    for each key in m.watches.Keys()
        m.watches[key].Rekeyed()
    end for
end sub

' A stream came that the keys do not open: the owner is asked for them again.
sub RoomRepair()
    now = m.net.Now()
    if m.current = "" or now - m.repairedAt < 6000 then return
    m.repairedAt = now
    m.Send({"type": "key_request"})
end sub

' Watches `sharer`'s `kind` stream. `hears` is told of it as watch.brs says, and
' `full: false` keeps to the small picture.
function RoomWatch(sharer as integer, kind as string, hears as object, full = true as boolean) as object
    key = sharer.ToStr() + ":" + kind
    if not m.watches.DoesExist(key) then m.watches[key] = WatchNew(m, sharer, kind, hears, full)
    return m.watches[key]
end function

' Ends the watch of a stream, and lets go of it: a watch and its room hold each other.
sub RoomUnwatch(key as string)
    watch = m.watches[key]
    if watch = invalid then return
    watch.Close()
    watch.room = invalid
    watch.hears = invalid
    m.watches.Delete(key)
end sub

' The room's timers, run every 50 ms however often it is called.
sub RoomTick(now as integer)
    if now - m.ticked < 50 then return
    m.ticked = now
    if m.state = "joining" then
        ' A server that never answers.
        if now - m.since > 10000 then
            socket = m.socket
            m.Closed("unreachable")
            socket.Close()
        end if
        return
    end if
    if m.state = "away" then
        if now >= m.retryAt then
            m.state = "returning"
            m.Connect()
        end if
    else if m.state = "returning" then
        ' A server that never answers this time.
        if now - m.since > m.CONNECT_MS then
            socket = m.socket
            m.Lost()
            if socket <> invalid then socket.Close()
        end if
    else if m.state = "open" then
        if now - m.heardAt > 10000 then
            socket = m.socket
            m.Lost()
            socket.Close()
        end if
    else
        return
    end if
    if m.state = "closed" then return
    if m.state = "open" then
        if now - m.pingedAt >= 2000 then
            m.pingedAt = now
            m.Send({"type": "ping"})
        end if
        if m.current = "" and m.owner > 0 and m.owner <> m.me and now - m.requestedAt >= 2000 then
            m.requestedAt = now
            m.Send({"type": "key_request"})
        end if
    end if
    ' The connections and the streams go on while the socket is away.
    for each name in m.pairs.Keys()
        pair = m.pairs[name]
        if pair <> invalid then
            if pair.state <> "open" and now - pair.since > 7000 then m.Drop(pair, true, false)
        end if
    end for
    for each key in m.watches.Keys()
        watch = m.watches[key]
        if watch <> invalid then watch.Tick(now)
    end for
end sub

' --- The connections, one to a member -----------------------------------------------------

' Whether a connection to member `id` may be tried: not while the pair is blocked.
function RoomReachable(id as integer) as boolean
    name = id.ToStr()
    if m.pairs.DoesExist(name) then return true
    block = m.blocked[name]
    if block = invalid then return true
    return m.net.Now() >= block.until
end function

' The connection to member `id`, started if there is none; invalid where none may be tried.
function RoomEnsure(id as integer) as dynamic
    name = id.ToStr()
    if not m.members.DoesExist(name) then return invalid
    if not m.Reachable(id) then return invalid
    pair = m.pairs[name]
    if pair = invalid then pair = m.Make(id, true)
    return pair
end function

' A channel named `label` to member `id`, once their connection is up. `asker` hears
' ChannelReady(id, channel), with invalid where none may be tried or the connection ends
' first: at once where that is already known, and later otherwise.
sub RoomOpen(id as integer, label as string, asker as object)
    pair = m.Ensure(id)
    if pair = invalid then
        asker.ChannelReady(id, invalid)
    else if pair.state = "open" then
        asker.ChannelReady(id, pair.peer.Open(label))
    else
        pair.waiting.Push({label: label, asker: asker})
    end if
end sub

function RoomMake(id as integer, call as boolean) as object
    m.serial = m.serial + 1
    pair = {
        id: id
        name: id.ToStr()
        serial: m.serial
        session: ""
        offers: m.me < id
        state: "connecting"
        answered: false
        described: false
        told: {}
        sent: false
        early: []
        waiting: []
        since: m.net.Now()
        peer: PeerNew(m.net, m)
    }
    pair.peer.pair = pair.name
    pair.peer.serial = pair.serial
    m.pairs[pair.name] = pair
    ' Only the member with the lower id offers. The other asks it to.
    if pair.offers then
        pair.session = (1 + U32(RandomBytes(4), 0) mod 2147483646&).ToStr()
        m.Signal(id, "offer", pair.session, pair.peer.Offer())
        pair.sent = true
        for each line in m.net.candidates
            pair.told[line] = true
        end for
    else if call then
        m.Signal(id, "call", "", "")
    end if
    return pair
end function

' Ends a pair's connection. `failed` keeps the pair from another try for a while, and
' `quiet` says the other end needs no goodbye.
sub RoomDrop(pair as object, failed as boolean, quiet as boolean)
    held = m.pairs[pair.name]
    if held = invalid then return
    if held.serial <> pair.serial then return
    m.pairs.Delete(pair.name)
    pair.state = "closed"
    if failed then
        pause = 15000
        last = m.blocked[pair.name]
        if last <> invalid then
            pause = last.pause * 2
            if pause > 60000 then pause = 60000
        end if
        m.blocked[pair.name] = {until: m.net.Now() + pause, pause: pause}
    end if
    if not quiet and pair.session <> "" then m.Signal(pair.id, "bye", pair.session, "")
    pair.peer.Close()
    pair.peer = invalid
    waiting = pair.waiting
    pair.waiting = []
    for each wanted in waiting
        wanted.asker.ChannelReady(pair.id, invalid)
    end for
end sub

sub RoomSignal(member as integer, signal as string, session as string, sdp as string)
    message = {"type": "peer_signal", "to": member, signal: signal}
    if signal = "offer" or signal = "answer" then message.description = {"type": signal, sdp: sdp}
    m.Send(message, session)
end sub

' A handshake signal from member `from`.
sub RoomSignalled(from as integer, kind as string, session as string, sdp as string, line as string)
    name = from.ToStr()
    pair = m.pairs[name]
    if kind = "call" then
        ' An offer still unanswered is on its way. An answered one the caller no longer
        ' holds is replaced.
        if m.me > from then return
        if pair <> invalid then
            if not pair.answered then return
            m.Drop(pair, false, true)
        end if
        m.blocked.Delete(name)
        if m.members.DoesExist(name) then m.Make(from, false)
        return
    end if
    if kind = "offer" then
        if m.me < from or session = "" or not m.members.DoesExist(name) then return
        if pair <> invalid then
            if pair.session <> "" then
                m.Drop(pair, false, true)
                pair = invalid
            end if
        end if
        m.blocked.Delete(name)
        if pair = invalid then pair = m.Make(from, false)
        pair.session = session
        answer = pair.peer.Answer(sdp)
        if answer = "" then
            m.Drop(pair, true, false)
            return
        end if
        pair.described = true
        for each early in pair.early
            pair.peer.Candidate(early)
        end for
        pair.early = []
        m.Signal(from, "answer", pair.session, answer)
        pair.sent = true
        for each line in m.net.candidates
            pair.told[line] = true
        end for
        return
    end if
    if pair = invalid then return
    if session = "" or session <> pair.session then return
    if kind = "bye" then
        m.Drop(pair, pair.state <> "open", true)
    else if kind = "answer" then
        if not pair.offers or pair.answered then return
        pair.answered = true
        if not pair.peer.Accept(sdp) then
            m.Drop(pair, true, false)
            return
        end if
        pair.described = true
        for each early in pair.early
            pair.peer.Candidate(early)
        end for
        pair.early = []
    else if kind = "candidate" then
        if pair.described then
            pair.peer.Candidate(line)
        else if pair.early.Count() < 64 then
            pair.early.Push(line)
        end if
    end if
end sub

' This Roku's address from outside is known, or is another now. A description that went
' out before says nothing of it, so those members are told it by itself.
sub RoomNetFound(line as string)
    for each name in m.pairs.Keys()
        pair = m.pairs[name]
        if pair <> invalid then
            if pair.sent and not pair.told.DoesExist(line) and pair.session <> "" then
                pair.told[line] = true
                m.Send({"type": "peer_signal", "to": pair.id, signal: "candidate", candidate: {media: pair.peer.mid, index: 0, candidate: line}}, pair.session)
            end if
        end if
    end for
end sub

' A connection came up or ended.
sub RoomPeerState(peer as object, state as string)
    pair = m.pairs[peer.pair]
    if pair = invalid then return
    if pair.serial <> peer.serial then return
    if state = "connected" then
        pair.state = "open"
        m.blocked.Delete(pair.name)
        waiting = pair.waiting
        pair.waiting = []
        for each wanted in waiting
            wanted.asker.ChannelReady(pair.id, peer.Open(wanted.label))
        end for
    else
        m.Drop(pair, pair.state <> "open", false)
    end if
end sub

' A page opens its control channel, which says nothing, and may open others to ask this
' member for something a Roku does not do: those are closed, as an older page closes them.
sub RoomPeerChannel(peer as object, channel as object)
    if channel.label <> "hywt" then channel.Close()
end sub

' --- What a message holds -----------------------------------------------------------------

function IsText(value as dynamic) as boolean
    return GetInterface(value, "ifString") <> invalid
end function

function IsMap(value as dynamic) as boolean
    return GetInterface(value, "ifAssociativeArray") <> invalid
end function

function IsList(value as dynamic) as boolean
    return GetInterface(value, "ifArray") <> invalid and GetInterface(value, "ifByteArray") = invalid
end function

function Yes(value as dynamic) as boolean
    if GetInterface(value, "ifBoolean") = invalid then return false
    return value
end function

' A whole number as an integer, or -1 for anything else: a member's id is a small one.
function Whole(value as dynamic) as integer
    if GetInterface(value, "ifInt") = invalid then return -1
    return value
end function
