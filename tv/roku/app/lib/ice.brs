' ICE (RFC 8445), kept to what one connection needs: answer the other end's checks, check
' every address it names or is heard from, and settle on the first pair that works both ways
' and is nominated. A controlling end nominates on every check.
'
' An address the other end named as its relay is also tried through this Roku's relay
' (`via`), but only once the direct ways have had RELAY_MS, since what goes through the
' relay is paid for and counted. A relayed way that was settled on gives way to a direct one
' that works later.
'
' Its owner sends for it (Transmit), hears of each address it comes to know (IceRoute), and
' hears when a pair is settled on (IceReady), once.

function IceNew(owner as object, controlling as boolean, ufrag as string, pwd as string) as object
    return {
        owner: owner
        controlling: controlling
        ufrag: ufrag
        pwd: Utf8(pwd)
        tiebreaker: RandomBytes(8)
        remote: invalid
        remotes: {}
        selected: invalid
        began: -1
        RELAY_MS: 1500
        SetRemote: IceSetRemote
        Add: IceAdd
        Check: IceCheck
        Settle: IceSettle
        Receive: IceReceive
        Tick: IceTick
    }
end function

' The other end's user fragment and password, from its description.
sub IceSetRemote(ufrag as string, pwd as string)
    m.remote = {ufrag: ufrag, pwd: Utf8(pwd)}
end sub

' An address the other end named, or was heard from. `via` is that address through this
' Roku's relay.
function IceAdd(ip as string, port as integer, via = false as boolean) as object
    name = ip + ":" + port.ToStr()
    if via then name = "r" + name
    if not m.remotes.DoesExist(name) then
        m.remotes[name] = {ip: ip, port: port, via: via, works: false, nominated: false, asked: {}, order: [], at: -1000000}
        m.owner.IceRoute(ip, port, via)
    end if
    return m.remotes[name]
end function

sub IceCheck(remote as object, now as integer)
    if m.remote = invalid then return
    remote.at = now
    id = RandomBytes(12)
    ' A peer-reflexive candidate's priority: type preference 110, local preference 65535,
    ' component 1.
    attrs = [[6, Utf8(m.remote.ufrag + ":" + m.ufrag)], [36, Bytes("6effffff")]]
    if m.controlling then
        attrs.Push([32810, m.tiebreaker])
        attrs.Push([37, Bytes()])
    else
        attrs.Push([32809, m.tiebreaker])
    end if
    name = id.ToHexString()
    remote.asked[name] = true
    remote.order.Push(name)
    if remote.order.Count() > 64 then remote.asked.Delete(remote.order.Shift())
    m.owner.Transmit(StunBuild(1, id, attrs, m.remote.pwd), remote.ip, remote.port, remote.via)
end sub

' Settles on a way that works and is nominated, a direct one before a relayed one. A
' relayed way already settled on gives way to a direct one.
sub IceSettle()
    if m.selected <> invalid then
        if not m.selected.via then return
    end if
    best = invalid
    for each name in m.remotes
        remote = m.remotes[name]
        if remote.works and remote.nominated then
            if best = invalid then
                best = remote
            else if best.via and not remote.via then
                best = remote
            end if
        end if
    end for
    if best = invalid then return
    if m.selected = invalid then
        m.selected = best
        m.owner.IceReady()
    else if not best.via then
        m.selected = best
    end if
end sub

' A STUN message (as StunParse gives it) from an address, or from it through the relay.
sub IceReceive(message as object, ip as string, port as integer, now as integer, via = false as boolean)
    place = ip + ":" + port.ToStr()
    if via then place = "r" + place
    if message.kind = 1 then
        name = message.attrs["6"]
        if name = invalid then return
        if Left(name.value.ToAsciiString(), Len(m.ufrag) + 1) <> m.ufrag + ":" then return
        if not StunVerified(message, m.pwd) then return
        m.owner.Transmit(StunBuild(&h0101, message.id, [[32, StunXorAddress(ip, port)]], m.pwd), ip, port, via)
        remote = m.Add(ip, port, via)
        if message.attrs.DoesExist("37") and not m.controlling then remote.nominated = true
        ' It is checked back at once, but for a relayed way of an end that nominates: that
        ' one waits its turn (IceTick), or the first check to come would settle on the relay.
        if not remote.works and now - remote.at >= 25 then
            if not (via and m.controlling) then m.Check(remote, now)
        end if
        m.Settle()
    else if message.kind = &h0101 then
        remote = m.remotes[place]
        if remote = invalid or m.remote = invalid then return
        if not remote.asked.DoesExist(message.id.ToHexString()) then return
        if not StunVerified(message, m.remote.pwd) then return
        remote.asked = {}
        remote.order = []
        remote.works = true
        if m.controlling then remote.nominated = true
        m.Settle()
    else if message.kind = &h0111 then
        ' 487: both ends took the same role. The other end says to switch.
        failure = message.attrs["9"]
        if failure = invalid then return
        if failure.value.Count() < 4 then return
        if failure.value[2] * 100 + failure.value[3] = 487 then m.controlling = not m.controlling
    end if
end sub

' Each tick: check every address until one is settled on, then keep that one alive. The
' relayed ways wait RELAY_MS for the direct ones. While a relayed way is the one settled on,
' the direct ones are still tried now and then.
sub IceTick(now as integer)
    if m.selected <> invalid then
        if now - m.selected.at >= 2000 then m.Check(m.selected, now)
        if not m.selected.via then return
        for each name in m.remotes
            remote = m.remotes[name]
            if not remote.via and now - remote.at >= 1000 then m.Check(remote, now)
        end for
        return
    end if
    if m.remote = invalid then return
    if m.began < 0 then m.began = now
    relays = now - m.began >= m.RELAY_MS
    for each name in m.remotes
        remote = m.remotes[name]
        if now - remote.at >= 50 then
            if relays or not remote.via then m.Check(remote, now)
        end if
    end for
end sub

' The address in a candidate line that this end can check, IPv4 over UDP, or invalid.
function IceCandidateAddress(line as string) as dynamic
    if Left(line, 2) = "a=" then line = Mid(line, 3)
    if Left(line, 10) = "candidate:" then line = Mid(line, 11)
    parts = line.Tokenize(" ")
    if parts.Count() < 6 then return invalid
    if LCase(parts[2]) <> "udp" then return invalid
    if not CreateObject("roRegex", "^\d+\.\d+\.\d+\.\d+$", "").IsMatch(parts[4]) then return invalid
    return {ip: parts[4], port: parts[5].ToInt()}
end function
