' A relay address on the room's TURN server (RFC 8656), for a Roku whose router, or the
' other end's, lets nothing in that a STUN answer could open. The server gives this Roku an
' address of its own there (an allocation). What the other end sends to that address the
' server passes to the Roku, and what the Roku sends through it leaves from there.
'
' The site's server only passes between two of its own relay addresses, so a relayed
' connection is this Roku's relay address to the other end's, and a channel is bound only to
' an address the other end named as a relay. A bound channel carries each datagram with four
' bytes before it (ChannelData), which costs a Roku next to nothing to read.
'
' The pass is the room's, from its welcome: a name that says when it ends and a password the
' server can check alone (turn.py). What comes through the relay is counted against this
' Roku's address at the machine's firewall, as a page's is.
'
' The address outlives a room. Leaving one only stops the asking for it (Rest), and the next
' room on the same server takes it up again with the pass it was had with: the server takes
' no other for it, and gives no second address to a socket that still has one.
'
' Kinds: allocate 3, refresh 4, channel bind 9, each with its success (&h0100 more) and its
' failure (&h0110 more), and a data indication &h0017. Attributes: USERNAME 6, ERROR-CODE 9,
' CHANNEL-NUMBER 12, LIFETIME 13, XOR-PEER-ADDRESS 18, DATA 19, REALM 20, NONCE 21,
' XOR-RELAYED-ADDRESS 22, and REQUESTED-TRANSPORT 25.

function TurnNew(net as object) as object
    return {
        net: net
        server: invalid
        place: ""
        name: ""
        pass: invalid
        user: ""
        secret: ""
        realm: invalid
        nonce: invalid
        key: invalid
        state: "idle"
        resting: true
        line: ""
        endsAt: 0
        renewAt: 0
        triedAt: -100000
        asked: {}
        channels: {}
        numbers: {}
        free: &h4000
        ' How long a relay address is asked for, in seconds (coturn gives ten minutes whatever
        ' is asked), how often that is asked again at least, and how often a channel in use
        ' is bound again: its leave to pass lasts five minutes.
        LIFE_S: 600
        RENEW_MS: 300000
        REBIND_MS: 240000
        ' How soon a request that got no answer is made again while what it renews still holds.
        AGAIN_MS: 15000
        Use: TurnUse
        Rest: TurnRest
        Lifetime: TurnLifetime
        Ask: TurnAsk
        Put: TurnPut
        Receive: TurnReceive
        Failed: TurnFailed
        Lost: TurnLost
        Tick: TurnTick
        Bind: TurnBind
        Channel: TurnChannel
        Relay: TurnRelay
        Unwrap: TurnUnwrap
        Indicated: TurnIndicated
        Release: TurnRelease
    }
end function

' The room's TURN server, "host:port", and this visit's pass to it. A relay address already
' held there is kept, with the pass it was had with. The newer pass serves the next time an
' address is asked for.
sub TurnUse(name as string, user as string, secret as string)
    if name <> m.name then
        m.Release()
        address = CreateObject("roSocketAddress")
        address.SetAddress(name)
        m.server = address
        m.name = name
    end if
    m.pass = {user: user, secret: secret}
    m.resting = false
end sub

' No room needs the relay address now. It is asked for no more, and the server lets it go
' when its time is up, unless a room takes it up before.
sub TurnRest()
    m.resting = true
end sub

' Gives the relay address back and forgets the server.
sub TurnRelease()
    if m.state = "ready" then m.Ask(4, [[13, Bytes("00000000")]], invalid)
    m.server = invalid
    m.name = ""
    m.pass = invalid
    m.resting = true
    m.Lost("idle")
end sub

' The relay address is no longer this Roku's. `state` is "idle", or "failed" to ask for one
' again in a while.
sub TurnLost(state as string)
    had = m.line
    m.state = state
    m.place = ""
    m.line = ""
    m.realm = invalid
    m.nonce = invalid
    m.key = invalid
    m.asked = {}
    for each address in m.channels
        channel = m.channels[address]
        channel.bound = false
        channel.asking = false
        channel.refused = false
    end for
    if state = "idle" then
        m.channels = {}
        m.numbers = {}
    end if
    if had <> "" then m.net.Named("relay", "")
end sub

' LIFE_S as a LIFETIME attribute's value.
function TurnLifetime() as object
    value = CreateObject("roByteArray")
    PutWord(value, m.LIFE_S)
    return value
end function

' Sends a request, signed once the server has said what to sign with. `about` is the channel
' a bind is for.
sub TurnAsk(kind as integer, attrs as object, about as dynamic)
    entry = {kind: kind, attrs: attrs, about: about, id: RandomBytes(12), at: m.net.Now(), tries: 1, rounds: 0}
    m.asked[entry.id.ToHexString()] = entry
    m.Put(entry)
end sub

sub TurnPut(entry as object)
    if m.server = invalid or m.net.socket = invalid then return
    attrs = []
    attrs.Append(entry.attrs)
    if m.key <> invalid then
        attrs.Push([6, Utf8(m.user)])
        attrs.Push([20, m.realm])
        attrs.Push([21, m.nonce])
    end if
    request = StunBuild(entry.kind, entry.id, attrs, m.key)
    m.net.socket.SetSendToAddress(m.server)
    m.net.socket.Send(request, 0, request.Count())
end sub

' A STUN answer from nobody's connection, and the address it came from. True where it
' answered something asked here.
function TurnReceive(message as object, now as integer, place as string) as boolean
    name = message.id.ToHexString()
    entry = m.asked[name]
    if entry = invalid then return false
    m.asked.Delete(name)
    if message.kind = entry.kind + &h0110 then
        code = 0
        failure = message.attrs["9"]
        if failure <> invalid then
            if failure.value.Count() >= 4 then code = failure.value[2] * 100 + failure.value[3]
        end if
        ' 401: the server wants to know who asks. 438: what it is signed with has aged.
        ' Either names what to sign with, and the same is asked again, twice at most.
        realm = message.attrs["20"]
        nonce = message.attrs["21"]
        fresh = (code = 401 or code = 438) and entry.rounds < 2
        if fresh and realm <> invalid and nonce <> invalid then
            m.realm = realm.value
            m.nonce = nonce.value
            m.key = Md5(Utf8(m.user + ":" + realm.value.ToAsciiString() + ":" + m.secret))
            again = {kind: entry.kind, attrs: entry.attrs, about: entry.about, id: RandomBytes(12), at: now, tries: 1, rounds: entry.rounds + 1}
            m.asked[again.id.ToHexString()] = again
            m.Put(again)
        else
            m.Failed(entry, now, true)
        end if
        return true
    end if
    if message.kind <> entry.kind + &h0100 then return true
    life = m.LIFE_S
    lasts = message.attrs["13"]
    if lasts <> invalid then
        if lasts.value.Count() = 4 then life = U32(lasts.value, 0)
    end if
    if life < 60 then life = 60
    if entry.kind = 3 then
        relayed = invalid
        found = message.attrs["22"]
        if found <> invalid then relayed = StunReadXorAddress(found.value)
        if relayed = invalid then
            m.Failed(entry, now, true)
            return true
        end if
        m.state = "ready"
        ' What the server relays is only taken from where this answer came from.
        m.place = place
        ' Asked again at half the time the server gave it.
        m.endsAt = now + life * 1000
        m.renewAt = now + life * 500
        if m.renewAt > now + m.RENEW_MS then m.renewAt = now + m.RENEW_MS
        ' Its priority: type preference 0, local preference 65535, component 1.
        m.line = "candidate:9 1 udp 16777215 " + relayed.ip + " " + relayed.port.ToStr() + " typ relay raddr 0.0.0.0 rport 0"
        m.net.Named("relay", m.line)
    else if entry.kind = 4 then
        m.endsAt = now + life * 1000
        m.renewAt = now + m.RENEW_MS
    else if entry.kind = 9 then
        if entry.about <> invalid then
            entry.about.bound = true
            entry.about.asking = false
        end if
    end if
    return true
end function

' A request the server turned down (`refused`), or never answered.
sub TurnFailed(entry as object, now as integer, refused as boolean)
    if entry.kind = 9 then
        channel = entry.about
        if channel = invalid then return
        channel.asking = false
        if refused then
            channel.bound = false
            channel.refused = true
        else if channel.bound then
            ' Its last binding still holds for a while: bound again soon.
            channel.at = now + m.AGAIN_MS - m.REBIND_MS
        end if
    else if entry.kind = 4 and not refused and now + 4 * m.AGAIN_MS < m.endsAt then
        ' No answer, and the address has time left: asked again soon.
        m.renewAt = now + m.AGAIN_MS
    else if entry.kind = 3 or entry.kind = 4 then
        ' No relay address, or none any more: asked for again in a while.
        m.triedAt = now
        m.Lost("failed")
    end if
end sub

sub TurnTick(now as integer)
    if m.server = invalid then return
    ' A request with no answer goes again after half a second, then one, two, and four.
    for each name in m.asked.Keys()
        entry = m.asked[name]
        if entry <> invalid then
            waits = [500, 1000, 2000, 4000]
            if now - entry.at >= waits[entry.tries - 1] then
                if entry.tries = 4 then
                    m.asked.Delete(name)
                    m.Failed(entry, now, false)
                else
                    entry.tries = entry.tries + 1
                    entry.at = now
                    m.Put(entry)
                end if
            end if
        end if
    end for
    if m.resting then
        ' Forgotten a little before the server lets it go.
        if m.state = "ready" and now + 2 * m.AGAIN_MS >= m.endsAt then m.Lost("idle")
        return
    end if
    if m.pass = invalid then return
    if m.state = "idle" or (m.state = "failed" and now - m.triedAt >= 20000) then
        m.state = "asking"
        m.triedAt = now
        m.user = m.pass.user
        m.secret = m.pass.secret
        m.key = invalid
        m.Ask(3, [[25, Bytes("11000000")], [13, m.Lifetime()]], invalid)
    end if
    if m.state <> "ready" then return
    if now >= m.renewAt then
        m.renewAt = now + m.RENEW_MS
        m.Ask(4, [[13, m.Lifetime()]], invalid)
    end if
    ' A channel lasts ten minutes and its leave to pass five. One in use is bound again
    ' every four, and one nothing tried to go through for as long is let go: its connection
    ' is gone.
    for each address in m.channels.Keys()
        channel = m.channels[address]
        if not channel.asking then
            if now - channel.used >= m.REBIND_MS then
                m.channels.Delete(address)
                m.numbers.Delete(channel.number.ToStr())
            else if not channel.refused then
                if not channel.bound or now - channel.at >= m.REBIND_MS then m.Channel(channel, now)
            end if
        end if
    end for
end sub

' A channel for an address the other end named as its relay. Tick binds it, and again.
sub TurnBind(ip as string, port as integer)
    if m.server = invalid then return
    address = ip + ":" + port.ToStr()
    if m.channels.DoesExist(address) then return
    if m.free > &h7FFE then return
    channel = {number: m.free, ip: ip, port: port, route: "r" + address, bound: false, asking: false, refused: false, at: 0, used: m.net.Now()}
    m.free = m.free + 1
    m.channels[address] = channel
    m.numbers[channel.number.ToStr()] = channel
    if m.state = "ready" then m.Channel(channel, channel.used)
end sub

' Asks the server to bind a channel, or to bind it again.
sub TurnChannel(channel as object, now as integer)
    channel.asking = true
    channel.at = now
    number = CreateObject("roByteArray")
    PutU16(number, channel.number)
    PutU16(number, 0)
    m.Ask(9, [[12, number], [18, StunXorAddress(channel.ip, channel.port)]], channel)
end sub

' Sends a datagram to the other end's relay address through this Roku's. Nothing goes
' while the channel is not bound.
sub TurnRelay(bytes as object, ip as string, port as integer)
    channel = m.channels[ip + ":" + port.ToStr()]
    if channel = invalid then return
    channel.used = m.net.Now()
    if not channel.bound then return
    out = CreateObject("roByteArray")
    PutU16(out, channel.number)
    PutU16(out, bytes.Count())
    out.Append(bytes)
    m.net.socket.SetSendToAddress(m.server)
    m.net.socket.Send(out, 0, out.Count())
end sub

' What a channel's datagram carries and whose relay address it came from, or invalid.
function TurnUnwrap(buffer as object, size as integer) as dynamic
    if size < 4 then return invalid
    length = U16(buffer, 2)
    if 4 + length > size then return invalid
    channel = m.numbers[U16(buffer, 0).ToStr()]
    if channel = invalid then return invalid
    channel.used = m.net.Now()
    return {bytes: buffer.Slice(4, 4 + length), ip: channel.ip, port: channel.port, route: channel.route}
end function

' The same from a data indication, which the server sends where no channel is bound yet.
function TurnIndicated(message as object) as dynamic
    from = invalid
    peer = message.attrs["18"]
    if peer <> invalid then from = StunReadXorAddress(peer.value)
    carried = message.attrs["19"]
    if from = invalid or carried = invalid then return invalid
    return {bytes: carried.value, ip: from.ip, port: from.port, route: "r" + from.ip + ":" + from.port.ToStr()}
end function
