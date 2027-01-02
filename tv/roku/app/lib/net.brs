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
    return {
        port: port
        clock: CreateObject("roTimespan")
        curve: P256New()
        identity: invalid
        spares: []
        socket: invalid
        candidates: []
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
        Spare: NetSpare
        Letters: NetLetters
    }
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
    m.candidates = []
    for each address in addresses
        count = m.candidates.Count()
        m.candidates.Push("candidate:" + (count + 1).ToStr() + " 1 udp " + (&h7EFFFFFF - count).ToStr() + " " + address + " " + local + " typ host")
    end for
    m.identity = CertNew(m.curve)
    return true
end function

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
        else
            bytes = buffer.Slice(0, size)
            if StunIs(bytes) then
                message = StunParse(bytes)
                if message <> invalid then
                    if message.kind = 1 then
                        ' A check is for whoever its name says, wherever it comes from.
                        peer = invalid
                        name = message.attrs["6"]
                        if name <> invalid then peer = m.names[name.value.ToAsciiString().Split(":")[0]]
                    end if
                    if peer <> invalid then peer.ice.Receive(message, from.GetHostName(), from.GetPort(), now)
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
