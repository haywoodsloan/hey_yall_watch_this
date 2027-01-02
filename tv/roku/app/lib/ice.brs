' ICE (RFC 8445), kept to what one connection needs: answer the other end's checks, check
' every address it names or is heard from, and settle on the first pair that works both ways
' and is nominated. A controlling end nominates on every check.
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

' An address the other end named, or was heard from.
function IceAdd(ip as string, port as integer) as object
    name = ip + ":" + port.ToStr()
    if not m.remotes.DoesExist(name) then
        m.remotes[name] = {ip: ip, port: port, works: false, nominated: false, asked: {}, order: [], at: -1000000}
        m.owner.IceRoute(ip, port)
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
    m.owner.Transmit(StunBuild(1, id, attrs, m.remote.pwd), remote.ip, remote.port)
end sub

sub IceSettle()
    if m.selected <> invalid then return
    for each name in m.remotes
        remote = m.remotes[name]
        if remote.works and remote.nominated then
            m.selected = remote
            m.owner.IceReady()
            return
        end if
    end for
end sub

' A STUN message (as StunParse gives it) from an address.
sub IceReceive(message as object, ip as string, port as integer, now as integer)
    if message.kind = 1 then
        name = message.attrs["6"]
        if name = invalid then return
        if Left(name.value.ToAsciiString(), Len(m.ufrag) + 1) <> m.ufrag + ":" then return
        if not StunVerified(message, m.pwd) then return
        m.owner.Transmit(StunBuild(&h0101, message.id, [[32, StunXorAddress(ip, port)]], m.pwd), ip, port)
        remote = m.Add(ip, port)
        if message.attrs.DoesExist("37") and not m.controlling then remote.nominated = true
        if not remote.works and now - remote.at >= 25 then m.Check(remote, now)
        m.Settle()
    else if message.kind = &h0101 then
        remote = m.remotes[ip + ":" + port.ToStr()]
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

' Each tick: check every address until one is settled on, then keep that one alive.
sub IceTick(now as integer)
    if m.selected <> invalid then
        if now - m.selected.at >= 2000 then m.Check(m.selected, now)
        return
    end if
    for each name in m.remotes
        remote = m.remotes[name]
        if now - remote.at >= 50 then m.Check(remote, now)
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
