' STUN messages (RFC 8489), as far as ICE's connectivity checks need them: binding requests
' and their answers, with the short-term MESSAGE-INTEGRITY and the FINGERPRINT.
'
' Kinds: a binding request is 1, its success &h0101, and its failure &h0111. Attributes:
' USERNAME 6, MESSAGE-INTEGRITY 8, ERROR-CODE 9, XOR-MAPPED-ADDRESS 32, PRIORITY 36,
' USE-CANDIDATE 37, FINGERPRINT 32808, ICE-CONTROLLED 32809, and ICE-CONTROLLING 32810.

' Whether a datagram is a STUN message and not DTLS (whose first byte is 20 to 63).
function StunIs(b as object) as boolean
    if b.Count() < 20 then return false
    if b[0] > 3 then return false
    return b[4] = &h21 and b[5] = &h12 and b[6] = &hA4 and b[7] = &h42
end function

' A message's kind, transaction id, and attributes (the first of each kind, by its number in
' decimal digits, as where it starts and its value), or invalid.
function StunParse(b as object) as dynamic
    length = U16(b, 2)
    if 20 + length > b.Count() then return invalid
    attrs = {}
    offset = 20
    while offset + 4 <= 20 + length
        kind = U16(b, offset)
        size = U16(b, offset + 2)
        if offset + 4 + size > b.Count() then return invalid
        name = kind.ToStr()
        if not attrs.DoesExist(name) then
            attrs[name] = {at: offset, value: b.Slice(offset + 4, offset + 4 + size)}
        end if
        offset = offset + 4 + size + ((4 - (size mod 4)) mod 4)
    end while
    return {kind: U16(b, 0), id: b.Slice(8, 20), attrs: attrs, raw: b}
end function

' Whether a parsed message carries a MESSAGE-INTEGRITY made with `key`.
function StunVerified(message as object, key as object) as boolean
    entry = message.attrs["8"]
    if entry = invalid then return false
    if entry.value.Count() <> 20 then return false
    head = message.raw.Slice(0, entry.at)
    length = entry.at + 4
    head[2] = length \ 256
    head[3] = length mod 256
    return Same(HmacSha1(key, head), entry.value)
end function

' A message of a kind with a transaction id and attributes (pairs of kind and bytes), signed
' with `key` unless that is invalid, and fingerprinted.
function StunBuild(kind as integer, id as object, attrs as object, key as dynamic) as object
    body = CreateObject("roByteArray")
    for each attr in attrs
        PutU16(body, attr[0])
        PutU16(body, attr[1].Count())
        body.Append(attr[1])
        body.Append(Zeros((4 - (attr[1].Count() mod 4)) mod 4))
    end for
    head = CreateObject("roByteArray")
    PutU16(head, kind)
    PutU16(head, 0)
    head.Append(Bytes("2112a442"))
    head.Append(id)
    if key <> invalid then
        StunLength(head, body.Count() + 24)
        mac = HmacSha1(key, Join([head, body]))
        PutU16(body, 8)
        PutU16(body, 20)
        body.Append(mac)
    end if
    StunLength(head, body.Count() + 8)
    out = Join([head, body])
    mark = Xor(out.GetCRC32(), &h5354554E)
    PutU16(out, 32808)
    PutU16(out, 4)
    PutWord(out, mark)
    return out
end function

sub StunLength(head as object, length as integer)
    head[2] = length \ 256
    head[3] = length mod 256
end sub

' An IPv4 address and port as an XOR-MAPPED-ADDRESS value.
function StunXorAddress(ip as string, port as integer) as object
    address = CreateObject("roByteArray")
    for each part in ip.Split(".")
        address.Push(part.ToInt())
    end for
    out = Bytes("0001")
    PutU16(out, Xor(port, &h2112))
    PutWord(out, Xor(Word(address, 0), &h2112A442))
    return out
end function

' The address and port in an XOR-MAPPED-ADDRESS value, or invalid.
function StunReadXorAddress(value as dynamic) as dynamic
    if value = invalid then return invalid
    if value.Count() < 8 then return invalid
    if value[1] <> 1 then return invalid
    address = CreateObject("roByteArray")
    PutWord(address, Xor(Word(value, 4), &h2112A442))
    ip = address[0].ToStr() + "." + address[1].ToStr() + "." + address[2].ToStr() + "." + address[3].ToStr()
    return {ip: ip, port: Xor(U16(value, 2), &h2112)}
end function
