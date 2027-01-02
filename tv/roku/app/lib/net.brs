' What every connection of the app shares: one UDP socket, the clock, the curve, this
' Roku's certificate, and the keys made ahead of time for handshakes.
'
' One socket carries every connection. A datagram is told apart by where it comes from, and
' a first check from an address nobody named by the name it is addressed to (the user
' fragment this end gave that connection). One socket means one message port to wait on,
' and one address to find when a route through a router is needed.
'
' The thread that owns it waits on `port`, then calls Read and Tick:
'
'     more = false
'     while true
'         if more then
'             message = net.port.GetMessage()
'         else
'             message = Wait(5, net.port)
'         end if
'         more = net.Read()
'         net.Tick()
'     end while

function NetNew(port as object) as object
    net = {
        port: port
        clock: CreateObject("roTimespan")
        curve: P256New()
        identity: invalid
        spares: []
        socket: invalid
        candidates: []
        hosts: []
        own: []
        local: 0
        asking: invalid
        reflexive: ""
        relayed: ""
        turn: invalid
        hears: invalid
        routes: {}
        names: {}
        peers: {}
        addresses: {}
        touched: {}
        ticked: 0
        buffer: invalid
        Listen: NetListen
        Now: NetNow
        Send: NetSend
        Read: NetRead
        Tick: NetTick
        Seek: NetSeek
        Ask: NetAsk
        Sought: NetSought
        Named: NetNamed
        Relay: NetRelay
        Inner: NetInner
        Spare: NetSpare
        Letters: NetLetters
    }
    net.turn = TurnNew(net)
    return net
end function

function NetNow() as integer
    return m.clock.TotalMilliseconds()
end function

' Opens the socket and makes the certificate. `addresses` are this Roku's own, where the
' caller knows better than the Roku does. Returns false where no socket could be had.
function NetListen(addresses = invalid as dynamic) as boolean
    m.socket = CreateObject("roDatagramSocket")
    bind = CreateObject("roSocketAddress")
    bind.SetAddress("0.0.0.0:0")
    if not m.socket.SetAddress(bind) then return false
    m.socket.SetMessagePort(m.port)
    m.socket.NotifyReadable(true)
    ' One buffer takes every datagram in turn.
    m.buffer = CreateObject("roByteArray")
    m.buffer[2047] = 0
    local = m.socket.GetAddress().GetPort().ToStr()
    if addresses = invalid then
        addresses = []
        found = CreateObject("roDeviceInfo").GetIPAddrs()
        for each name in found
            addresses.Push(found[name])
        end for
    end if
    m.own = addresses
    m.local = local.ToInt()
    m.hosts = []
    for each address in addresses
        count = m.hosts.Count()
        m.hosts.Push("candidate:" + (count + 1).ToStr() + " 1 udp " + (&h7EFFFFFF - count).ToStr() + " " + address + " " + local + " typ host")
    end for
    m.candidates = []
    m.candidates.Append(m.hosts)
    m.identity = CertNew(m.curve)
    return true
end function

' --- This Roku's address from outside -----------------------------------------------------
'
' Behind a home router the Roku's own address means nothing to a page in another home. A
' STUN server says which address and port the router gave this socket, and the page is told
' that one too (a "srflx" candidate). Both ends then send to each other's outside address,
' which is what opens both routers. One socket carries every connection, so one answer
' serves them all, as long as the router gives the socket one outside address wherever it
' sends: most home routers do. The asking goes on every 20 s, which keeps the router's
' entry and notices a new address.

' Begins asking the first STUN server among `servers`, the room's list as its welcome gives
' it (`[{urls: ["stun:host:3478"]}, ...]`), or stops with invalid or none.
sub NetSeek(servers as dynamic)
    if m.socket = invalid then return
    ' The room's TURN server and this visit's pass to it (turn.brs), or none.
    relay = NetTurnEntry(servers)
    if relay = invalid then
        m.turn.Rest()
    else
        m.turn.Use(relay.name, relay.user, relay.secret)
    end if
    name = NetStunName(servers)
    if name <> "" and m.asking <> invalid then
        if m.asking.name = name then return
    end if
    m.asking = invalid
    m.Named("reflexive", "")
    if name = "" then return
    ' A name is looked up here, once.
    address = CreateObject("roSocketAddress")
    address.SetAddress(name)
    m.asking = {name: name, address: address, id: invalid, tries: 0, at: -100000, wait: 0, heard: false}
end sub

' The host and port of the first STUN server in a room's list, or "".
function NetStunName(servers as dynamic) as string
    if GetInterface(servers, "ifArray") = invalid then return ""
    for each server in servers
        urls = invalid
        if GetInterface(server, "ifAssociativeArray") <> invalid then urls = server.urls
        if GetInterface(urls, "ifString") <> invalid then urls = [urls]
        if GetInterface(urls, "ifArray") <> invalid then
            for each url in urls
                if GetInterface(url, "ifString") <> invalid then
                    if LCase(Left(url, 5)) = "stun:" then
                        name = Mid(url, 6).Split("?")[0]
                        ' An IPv6 address is not one this end can use.
                        if name <> "" and Instr(1, name, "[") = 0 then
                            if Instr(1, name, ":") = 0 then name = name + ":3478"
                            return name
                        end if
                    end if
                end if
            end for
        end if
    end for
    return ""
end function

' The first TURN server over UDP in a room's list, with the pass beside it, or invalid.
function NetTurnEntry(servers as dynamic) as dynamic
    if GetInterface(servers, "ifArray") = invalid then return invalid
    for each server in servers
        if GetInterface(server, "ifAssociativeArray") <> invalid then
            urls = server.urls
            if GetInterface(urls, "ifString") <> invalid then urls = [urls]
            user = server.username
            secret = server.credential
            known = GetInterface(user, "ifString") <> invalid and GetInterface(secret, "ifString") <> invalid
            if known and GetInterface(urls, "ifArray") <> invalid then
                for each url in urls
                    if GetInterface(url, "ifString") <> invalid then
                        parts = url.Split("?")
                        over = "udp"
                        if parts.Count() > 1 then over = LCase(parts[1].Replace("transport=", ""))
                        if LCase(Left(url, 5)) = "turn:" and over = "udp" then
                            name = Mid(parts[0], 6)
                            if name <> "" and Instr(1, name, "[") = 0 then
                                if Instr(1, name, ":") = 0 then name = name + ":3478"
                                return {name: name, user: user, secret: secret}
                            end if
                        end if
                    end if
                end for
            end if
        end if
    end for
    return invalid
end function

' Asks, asks again while no answer comes (after 0.5, 1, 2, and 4 s), and starts over every
' 20 s, heard or not.
sub NetAsk(now as integer)
    seek = m.asking
    if now - seek.at < seek.wait then return
    if seek.heard or seek.tries >= 5 then
        seek.heard = false
        seek.tries = 0
    end if
    if seek.tries = 0 then seek.id = RandomBytes(12)
    waits = [500, 1000, 2000, 4000, 20000]
    seek.wait = waits[seek.tries]
    seek.tries = seek.tries + 1
    seek.at = now
    request = StunBuild(1, seek.id, [], invalid)
    m.socket.SetSendToAddress(seek.address)
    m.socket.Send(request, 0, request.Count())
end sub

' An answer from nobody's connection: the STUN server's, if it is to what was last asked.
sub NetSought(message as object)
    seek = m.asking
    if seek = invalid or message.kind <> &h0101 then return
    if seek.id = invalid then return
    if not Same(message.id, seek.id) then return
    entry = message.attrs["32"]
    if entry = invalid then return
    found = StunReadXorAddress(entry.value)
    if found = invalid then return
    seek.heard = true
    seek.at = m.Now()
    seek.wait = 20000
    ' An address that is this Roku's own is no news: nothing stands between.
    line = "candidate:" + (m.hosts.Count() + 1).ToStr() + " 1 udp 1694498815 " + found.ip + " " + found.port.ToStr() + " typ srflx raddr 0.0.0.0 rport 0"
    if found.port = m.local then
        for each address in m.own
            if address = found.ip then line = ""
        end for
    end if
    m.Named("reflexive", line)
end sub

' An address of this Roku's beyond its own: the one its router shows ("reflexive") or the
' one on the TURN server ("relay"), as a candidate line, or "" where it has none now. A new
' one is told to whoever holds the room, for the members whose descriptions lack it.
sub NetNamed(kind as string, line as string)
    if kind = "relay" then
        if line = m.relayed then return
        m.relayed = line
    else
        if line = m.reflexive then return
        m.reflexive = line
    end if
    m.candidates = []
    m.candidates.Append(m.hosts)
    if m.reflexive <> "" then m.candidates.Push(m.reflexive)
    if m.relayed <> "" then m.candidates.Push(m.relayed)
    if line <> "" and m.hears <> invalid then m.hears.NetFound(line)
end sub

' Sends through this Roku's relay address to the other end's.
sub NetRelay(bytes as object, ip as string, port as integer)
    if m.socket <> invalid then m.turn.Relay(bytes, ip, port)
end sub

' A datagram that came through the relay, from the other end's relay address: to its
' connection, as one from the socket is.
sub NetInner(inner as dynamic, now as integer)
    if inner = invalid then return
    bytes = inner.bytes
    if bytes.Count() < 1 then return
    peer = m.routes[inner.route]
    first = bytes[0]
    if first >= 20 and first <= 63 then
        if peer <> invalid then
            peer.Datagram(bytes, now)
            m.touched[peer.ufrag] = peer
        end if
    else if StunIs(bytes) then
        message = StunParse(bytes)
        if message = invalid then return
        if message.kind = 1 then
            peer = invalid
            name = message.attrs["6"]
            if name <> invalid then peer = m.names[name.value.ToAsciiString().Split(":")[0]]
        end if
        if peer <> invalid then peer.ice.Receive(message, inner.ip, inner.port, now, true)
    end if
end sub

sub NetSend(bytes as object, ip as string, port as integer)
    if m.socket = invalid then return
    name = ip + ":" + port.ToStr()
    if not m.addresses.DoesExist(name) then
        address = CreateObject("roSocketAddress")
        address.SetAddress(name)
        m.addresses[name] = address
    end if
    m.socket.SetSendToAddress(m.addresses[name])
    m.socket.Send(bytes, 0, bytes.Count())
end sub

' Takes the datagrams that have come, each to its connection, and then has each connection
' that heard something acknowledge it. At most BATCH at a time, so that a flood of them can't
' keep the thread from its timers: true says there may be more.
function NetRead() as boolean
    socket = m.socket
    if socket = invalid then return false
    buffer = m.buffer
    routes = m.routes
    touched = m.touched
    now = m.Now()
    count = 0
    while count < 64
        if not socket.IsReadable() then exit while
        size = socket.Receive(buffer, 0, 2048)
        if size <= 0 then exit while
        count = count + 1
        from = socket.GetReceivedFromAddress()
        peer = routes[from.GetAddress()]
        first = buffer[0]
        if first >= 20 and first <= 63 then
            ' DTLS, which is nearly every datagram.
            if peer <> invalid then
                peer.Datagram(buffer.Slice(0, size), now)
                touched[peer.ufrag] = peer
            end if
        else if first >= 64 and first <= 127 then
            ' A channel of the relay, which only the relay may speak on.
            if from.GetAddress() = m.turn.place then m.Inner(m.turn.Unwrap(buffer, size), now)
        else
            bytes = buffer.Slice(0, size)
            if StunIs(bytes) then
                message = StunParse(bytes)
                if message <> invalid then
                    if message.kind = &h0017 then
                        ' The relay's, where no channel is bound yet.
                        if from.GetAddress() = m.turn.place then m.Inner(m.turn.Indicated(message), now)
                    else
                        if message.kind = 1 then
                            ' A check is for whoever its name says, wherever it comes from.
                            peer = invalid
                            name = message.attrs["6"]
                            if name <> invalid then peer = m.names[name.value.ToAsciiString().Split(":")[0]]
                        end if
                        if peer <> invalid then
                            peer.ice.Receive(message, from.GetHostName(), from.GetPort(), now)
                        else if not m.turn.Receive(message, now, from.GetAddress()) then
                            ' An answer from nobody's connection: the STUN server's.
                            m.Sought(message)
                        end if
                    end if
                end if
            end if
        end if
    end while
    if touched.Count() > 0 then
        for each name in touched
            peer = touched[name]
            if peer.sctp <> invalid then peer.sctp.Flush()
        end for
        m.touched = {}
    end if
    return count = 64
end function

' The connections' own timers, run every TICK_MS however often it is called.
sub NetTick()
    now = m.Now()
    if now - m.ticked < 20 then return
    m.ticked = now
    if m.asking <> invalid then m.Ask(now)
    m.turn.Tick(now)
    for each name in m.peers
        m.peers[name].Tick(now)
    end for
end sub

' What one handshake uses up: one made ahead of time, or made now.
function NetSpare() as object
    if m.spares.Count() > 0 then return m.spares.Shift()
    return CertSpare(m.curve)
end function

' So many random letters and digits.
function NetLetters(count as integer) as string
    text = ToBase64Url(RandomBytes(count)).Replace("-", "a").Replace("_", "b")
    return Left(text, count)
end function
