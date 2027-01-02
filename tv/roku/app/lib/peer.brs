' One WebRTC connection as a Roku holds it: ICE to find the route, DTLS as the client, and
' SCTP for data channels, on the app's one socket (net.brs). There is no media: an offer's
' other sections are kept silent, so a browser's call audio falls back to its data channel.
'
' Its owner hears of its state, "connected" or "closed" (PeerState), and of each channel
' the other end opens (PeerChannel).

function PeerNew(net as object, owner as object) as object
    peer = {
        net: net
        owner: owner
        ufrag: net.Letters(4)
        pwd: net.Letters(24)
        mid: "0"
        state: "new"
        ice: invalid
        dtls: invalid
        sctp: invalid
        ended: false
        Build: PeerBuild
        Secure: PeerSecure
        Transport: PeerTransport
        Section: PeerSection
        Silent: PeerSilent
        Describe: PeerDescribe
        Heard: PeerHeard
        Offer: PeerOffer
        Accept: PeerAccept
        Answer: PeerAnswer
        Candidate: PeerCandidate
        Transmit: PeerTransmit
        Datagram: PeerDatagram
        Tick: PeerTick
        Open: PeerOpen
        Close: PeerClose
        IceReady: PeerIceReady
        IceRoute: PeerIceRoute
        DtlsOut: PeerDtlsOut
        DtlsUp: PeerDtlsUp
        DtlsIn: PeerDtlsIn
        DtlsDown: PeerClose
        SctpOut: PeerSctpOut
        SctpUp: PeerSctpUp
        SctpHeard: PeerSctpHeard
        SctpDown: PeerClose
    }
    net.names[peer.ufrag] = peer
    net.peers[peer.ufrag] = peer
    return peer
end function

' What a description says that this end needs: the ICE names, the fingerprint, the DTLS
' role, its sections, and any candidates in it.
function PeerDescription(sdp as string) as object
    found = {ufrag: "", pwd: "", fingerprint: "", setup: "", sections: [], candidates: []}
    section = invalid
    for each line in CreateObject("roRegex", "\r?\n", "").Split(sdp)
        if Left(line, 2) = "m=" then
            parts = Mid(line, 3).Tokenize(" ")
            section = {kind: parts[0], protocol: parts[2], formats: [], mid: "", maps: {}}
            for i = 3 to parts.Count() - 1
                section.formats.Push(parts[i])
            end for
            found.sections.Push(section)
        else if Left(line, 6) = "a=mid:" then
            if section <> invalid then section.mid = Mid(line, 7)
        else if Left(line, 9) = "a=rtpmap:" then
            if section <> invalid then section.maps[Mid(line, 10).Tokenize(" ")[0]] = line
        else if Left(line, 12) = "a=ice-ufrag:" then
            if found.ufrag = "" then found.ufrag = Mid(line, 13)
        else if Left(line, 10) = "a=ice-pwd:" then
            if found.pwd = "" then found.pwd = Mid(line, 11)
        else if LCase(Left(line, 22)) = "a=fingerprint:sha-256 " then
            if found.fingerprint = "" then found.fingerprint = Mid(line, 23).Trim()
        else if Left(line, 8) = "a=setup:" then
            if found.setup = "" then found.setup = Mid(line, 9).Trim()
        else if Left(line, 12) = "a=candidate:" then
            found.candidates.Push(line)
        end if
    end for
    return found
end function

sub PeerBuild(controlling as boolean)
    m.ice = IceNew(m, controlling, m.ufrag, m.pwd)
    m.sctp = SctpNew(m, true)
end sub

sub PeerSecure(fingerprint as string)
    m.dtls = DtlsNew(m, m.net.curve, m.net.identity, fingerprint, m.net.Spare())
end sub

' The lines every section carries: the route's names, this end's certificate, and its role.
' The first section also carries this end's addresses: a browser reads them only there,
' since every section shares the first one's route.
function PeerTransport(mid as string, first as boolean) as object
    lines = ["c=IN IP4 0.0.0.0", "a=ice-ufrag:" + m.ufrag, "a=ice-pwd:" + m.pwd]
    lines.Push("a=fingerprint:sha-256 " + m.net.identity.fingerprint)
    lines.Push("a=setup:active")
    lines.Push("a=mid:" + mid)
    if first then
        for each line in m.net.candidates
            lines.Push("a=" + line)
        end for
    end if
    return lines
end function

function PeerSection(mid as string, first as boolean) as object
    lines = ["m=application 9 UDP/DTLS/SCTP webrtc-datachannel"]
    lines.Append(m.Transport(mid, first))
    lines.Push("a=sctp-port:5000")
    lines.Push("a=max-message-size:262144")
    return lines
end function

' A sound or picture section of an offer, taken and kept silent both ways. Chromium's offer
' puts its call audio first, and turning the first section of a bundle down leaves the
' browser unable to apply the answer.
function PeerSilent(section as object, first as boolean) as object
    format = section.formats[0]
    lines = ["m=" + section.kind + " 9 " + section.protocol + " " + format]
    lines.Append(m.Transport(section.mid, first))
    lines.Push("a=inactive")
    lines.Push("a=rtcp-mux")
    if section.maps.DoesExist(format) then lines.Push(section.maps[format])
    return lines
end function

function PeerDescribe(lines as object, mids as object) as string
    head = ["v=0", "o=- " + (1000000 + m.net.Now()).ToStr() + " 2 IN IP4 127.0.0.1", "s=-", "t=0 0"]
    head.Push("a=group:BUNDLE " + mids.Join(" "))
    head.Append(lines)
    head.Push("")
    return head.Join(Chr(13) + Chr(10))
end function

sub PeerHeard(remote as object)
    m.ice.SetRemote(remote.ufrag, remote.pwd)
    m.Secure(remote.fingerprint)
    for each line in remote.candidates
        m.Candidate(line)
    end for
end sub

' This end's offer: one section, for data.
function PeerOffer() as string
    m.Build(true)
    m.mid = "0"
    return m.Describe(m.Section("0", true), ["0"])
end function

' The other end's answer to that offer. False for one this end can't go on with.
function PeerAccept(sdp as string) as boolean
    remote = PeerDescription(sdp)
    if remote.setup = "active" or m.ice = invalid then return false
    m.Heard(remote)
    return true
end function

' This end's answer to the other end's offer: its data section taken, and every other one
' kept silent. "" for an offer this end can't answer.
function PeerAnswer(sdp as string) as string
    remote = PeerDescription(sdp)
    if remote.setup = "active" then return ""
    data = false
    for each section in remote.sections
        if section.kind = "application" then data = true
    end for
    if not data then return ""
    m.Build(false)
    lines = []
    mids = []
    for each section in remote.sections
        first = mids.Count() = 0
        if section.kind = "application" then
            lines.Append(m.Section(section.mid, first))
        else
            lines.Append(m.Silent(section, first))
        end if
        mids.Push(section.mid)
    end for
    m.Heard(remote)
    m.mid = mids[0]
    return m.Describe(lines, mids)
end function

' A candidate the other end found.
sub PeerCandidate(line as string)
    if m.ice = invalid then return
    address = IceCandidateAddress(line)
    if address = invalid then return
    m.ice.Add(address.ip, address.port)
    ' Its relay address is also one to reach through this Roku's relay.
    if Instr(1, line, " typ relay") > 0 then m.ice.Add(address.ip, address.port, true)
end sub

' `via` sends through this Roku's relay.
sub PeerTransmit(bytes as object, ip as string, port as integer, via = false as boolean)
    if m.state = "closed" then return
    if via then
        m.net.Relay(bytes, ip, port)
    else
        m.net.Send(bytes, ip, port)
    end if
end sub

' ICE knows a new address of the other end: what comes from it is this connection's. One
' through the relay needs a channel there.
sub PeerIceRoute(ip as string, port as integer, via = false as boolean)
    if via then
        m.net.routes["r" + ip + ":" + port.ToStr()] = m
        m.net.turn.Bind(ip, port)
    else
        m.net.routes[ip + ":" + port.ToStr()] = m
    end if
end sub

sub PeerIceReady()
    m.dtls.Start(m.net.Now())
end sub

sub PeerDtlsOut(bytes as object)
    remote = m.ice.selected
    if remote <> invalid then m.Transmit(bytes, remote.ip, remote.port, remote.via)
end sub

sub PeerDtlsUp()
end sub

sub PeerDtlsIn(bytes as object)
    m.sctp.Receive(bytes, m.net.Now())
end sub

sub PeerSctpOut(bytes as object)
    m.dtls.Write(bytes)
end sub

sub PeerSctpUp()
    m.state = "connected"
    m.owner.PeerState(m, "connected")
end sub

sub PeerSctpHeard(channel as object)
    m.owner.PeerChannel(m, channel)
end sub

' A DTLS datagram from the other end.
sub PeerDatagram(bytes as object, now as integer)
    if m.state = "closed" or m.dtls = invalid then return
    m.dtls.Receive(bytes, now)
end sub

sub PeerTick(now as integer)
    if m.state = "closed" or m.ice = invalid then return
    m.ice.Tick(now)
    if m.dtls <> invalid then m.dtls.Tick(now)
    if m.state <> "closed" then m.sctp.Tick(now)
end sub

' A data channel with a label, or invalid while the connection is not up.
function PeerOpen(label as string, ordered = true as boolean) as dynamic
    if m.state <> "connected" then return invalid
    return m.sctp.Open(label, ordered)
end function

' Ends the connection. The goodbyes go out first, so a page knows at once.
sub PeerClose()
    if m.ended then return
    m.ended = true
    if m.sctp <> invalid then m.sctp.Finish(true)
    if m.dtls <> invalid then m.dtls.Close()
    m.state = "closed"
    gone = []
    for each name in m.net.routes
        if m.net.routes[name].ufrag = m.ufrag then gone.Push(name)
    end for
    for each name in gone
        m.net.routes.Delete(name)
    end for
    m.net.names.Delete(m.ufrag)
    m.net.peers.Delete(m.ufrag)
    owner = m.owner
    m.owner = invalid
    if owner <> invalid then owner.PeerState(m, "closed")
end sub
