' Holds connections for tests/roku/brs-peer.cjs, which speaks to it over a WebSocket: a line
' of JSON each way. The test names each connection, and this script numbers the channels.
'
' Asked: {op: "offer" | "answer" | "accept" | "candidate" | "open" | "say" | "digest" | "shut"
' | "close" | "quit", peer, ...}. Told: {event: "ready" | "sdp" | "accepted" | "state" |
' "channel" | "message" | "digest" | "closed", peer, ...}. A message's bytes go both ways as hexadecimal digits. On a channel
' the test asked it of ("digest"), bytes that come are told by their size, their first four,
' and their SHA-256 alone.

sub main(args as dynamic)
    input = ParseJson(ReadAsciiFile("pkg:/input.json"))
    port = CreateObject("roMessagePort")
    rig = {
        net: NetNew(port)
        socket: CreateObject("roWebSocket")
        peers: {}
        channels: {}
        count: 0
        Tell: RigTell
        Asked: RigAsked
        Keep: RigKeep
        PeerState: RigPeerState
        PeerChannel: RigPeerChannel
        ChannelMessage: RigChannelMessage
        ChannelClosed: RigChannelClosed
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
    rig.socket.Open(0)
    more = false
    while true
        if more then
            message = port.GetMessage()
        else
            message = Wait(5, port)
        end if
        if type(message) = "roWebSocketEvent" then
            kind = message.GetType()
            if kind = 1 then
                rig.Tell({event: "ready", candidates: rig.net.candidates, fingerprint: rig.net.identity.fingerprint})
            else if kind = 5 then
                asked = ParseJson(message.GetInfo().Text)
                if asked.op = "quit" then exit while
                rig.Asked(asked)
            else if kind = 2 or kind = 3 then
                exit while
            end if
        end if
        more = rig.net.Read()
        rig.net.Tick()
    end while
    rig.socket.Close()
end sub

sub RigTell(told as object)
    m.socket.Send(FormatJson(told))
end sub

sub RigAsked(asked as object)
    op = asked.op
    peer = invalid
    if asked.peer <> invalid then peer = m.peers[asked.peer]
    if op = "offer" or op = "answer" then
        peer = PeerNew(m.net, m)
        peer.name = asked.peer
        m.peers[asked.peer] = peer
        if op = "offer" then
            m.Tell({event: "sdp", peer: asked.peer, sdp: peer.Offer()})
        else
            m.Tell({event: "sdp", peer: asked.peer, sdp: peer.Answer(asked.sdp)})
        end if
    else if op = "say" then
        channel = m.channels[asked.channel.ToStr()]
        if channel = invalid then return
        if asked.text <> invalid then
            channel.Say(asked.text)
        else
            channel.Say(Bytes(asked.hex))
        end if
    else if op = "digest" then
        channel = m.channels[asked.channel.ToStr()]
        if channel <> invalid then
            channel.digest = true
            m.Tell({event: "digest", channel: channel.number})
        end if
    else if op = "shut" then
        channel = m.channels[asked.channel.ToStr()]
        if channel <> invalid then channel.Close()
    else if peer = invalid then
        return
    else if op = "accept" then
        m.Tell({event: "accepted", peer: asked.peer, ok: peer.Accept(asked.sdp)})
    else if op = "candidate" then
        peer.Candidate(asked.line)
    else if op = "open" then
        channel = peer.Open(asked.label, asked.ordered)
        if channel <> invalid then m.Keep(peer, channel, true)
    else if op = "close" then
        peer.Close()
    end if
end sub

sub RigKeep(peer as object, channel as object, mine as boolean)
    m.count = m.count + 1
    channel.number = m.count
    channel.peerName = peer.name
    channel.handler = m
    m.channels[m.count.ToStr()] = channel
    m.Tell({event: "channel", peer: peer.name, channel: m.count, label: channel.label, ordered: channel.ordered, mine: mine})
end sub

sub RigPeerState(peer as object, state as string)
    m.Tell({event: "state", peer: peer.name, state: state})
end sub

sub RigPeerChannel(peer as object, channel as object)
    m.Keep(peer, channel, false)
end sub

sub RigChannelMessage(channel as object, message as dynamic, text as boolean)
    told = {event: "message", channel: channel.number}
    if text then
        told.text = message
    else if channel.digest = true then
        told.size = message.Count()
        told.head = LCase(message.Slice(0, 4).ToHexString())
        told.sha = LCase(Sha256(message).ToHexString())
    else
        told.hex = LCase(message.ToHexString())
    end if
    m.Tell(told)
end sub

sub RigChannelClosed(channel as object)
    m.Tell({event: "closed", channel: channel.number})
end sub
