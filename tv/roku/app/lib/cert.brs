' What DTLS needs besides its records: a self-signed X.509 certificate for a P-256 key, built
' by hand since a Roku has nothing that makes one, the key in the other end's certificate, and
' signatures in the form certificates and handshakes carry them (DER).
'
' WebRTC checks a certificate only against the fingerprint in the description, so ours needs
' no more than a name, dates, and the key.

' --- DER ----------------------------------------------------------------------------------

' One DER element: a tag, and parts that make its contents.
function Der(tag as integer, parts as object) as object
    body = Join(parts)
    out = CreateObject("roByteArray")
    out.Push(tag)
    size = body.Count()
    if size < 128 then
        out.Push(size)
    else if size < 256 then
        out.Push(&h81)
        out.Push(size)
    else
        out.Push(&h82)
        PutU16(out, size)
    end if
    out.Append(body)
    return out
end function

' The element at a place in DER bytes: its tag, where its contents start, their size, and
' where the next element starts. Invalid for bytes that are not one.
function DerRead(b as object, at as integer) as dynamic
    if at < 0 or at + 2 > b.Count() then return invalid
    size = b[at + 1]
    start = at + 2
    if size >= 128 then
        count = size - 128
        if count < 1 or count > 2 or start + count > b.Count() then return invalid
        size = 0
        for i = 0 to count - 1
            size = size * 256 + b[start + i]
        end for
        start = start + count
    end if
    if start + size > b.Count() then return invalid
    return {tag: b[at], at: start, size: size, after: start + size}
end function

' A number of 64 hexadecimal digits as a DER integer: no more leading zeros than it needs to
' stay above zero.
function DerInteger(hex as string) as object
    while Len(hex) > 2 and Left(hex, 2) = "00"
        hex = Mid(hex, 3)
    end while
    if Val(Left(hex, 1), 16) >= 8 then hex = "00" + hex
    return Der(2, [Bytes(hex)])
end function

' An ECDSA signature's two numbers as DER.
function DerSignature(signature as object) as object
    return Der(&h30, [DerInteger(signature.r), DerInteger(signature.s)])
end function

' The two numbers of an ECDSA signature in DER, as 64 hexadecimal digits each, or invalid.
function DerReadSignature(b as object) as dynamic
    whole = DerRead(b, 0)
    if whole = invalid then return invalid
    if whole.tag <> &h30 then return invalid
    numbers = []
    at = whole.at
    for i = 1 to 2
        part = DerRead(b, at)
        if part = invalid then return invalid
        if part.tag <> 2 or part.size < 1 or part.size > 33 then return invalid
        hex = LCase(b.Slice(part.at, part.after).ToHexString())
        if part.size = 33 then
            if Left(hex, 2) <> "00" then return invalid
            hex = Mid(hex, 3)
        end if
        numbers.Push(Right(String(64, "0") + hex, 64))
        at = part.after
    end for
    return {r: numbers[0], s: numbers[1]}
end function

' --- Certificates -------------------------------------------------------------------------

' The P-256 public key in a certificate, as 128 hexadecimal digits, or invalid for a
' certificate with another kind of key.
function CertPoint(cert as object) as dynamic
    whole = DerRead(cert, 0)
    if whole = invalid then return invalid
    tbs = DerRead(cert, whole.at)
    if tbs = invalid then return invalid
    field = DerRead(cert, tbs.at)
    if field = invalid then return invalid
    ' After the version, where there is one: the serial number, the signature's kind, the
    ' issuer, the dates, the subject, and then the key.
    skip = 6
    if field.tag <> &hA0 then skip = 5
    for i = 1 to skip
        field = DerRead(cert, field.after)
        if field = invalid then return invalid
    end for
    kind = DerRead(cert, field.at)
    if kind = invalid then return invalid
    if LCase(cert.Slice(kind.at, kind.after).ToHexString()) <> "06072a8648ce3d020106082a8648ce3d030107" then return invalid
    key = DerRead(cert, kind.after)
    if key = invalid then return invalid
    if key.tag <> 3 or key.size <> 66 then return invalid
    if cert[key.at] <> 0 or cert[key.at + 1] <> 4 then return invalid
    return LCase(cert.Slice(key.at + 2, key.after).ToHexString())
end function

' A certificate's fingerprint as a description writes it: SHA-256, in upper-case pairs.
function CertFingerprint(cert as object) as string
    hex = UCase(Sha256(cert).ToHexString())
    out = Left(hex, 2)
    for i = 3 to 63 step 2
        out = out + ":" + Mid(hex, i, 2)
    end for
    return out
end function

' A new key pair and its certificate: the key, the certificate, and its fingerprint.
function CertNew(curve as object) as object
    key = ""
    while not P256ValidKey(curve, key)
        key = LCase(RandomBytes(32).ToHexString())
    end while
    point = Bytes("04" + P256Public(curve, key))
    ecdsa = Der(&h30, [Bytes("06082a8648ce3d040302")])
    name = Der(&h30, [Der(&h31, [Der(&h30, [Bytes("0603550403"), Der(&h0C, [Utf8("hywt")])])])])
    dates = Der(&h30, [Der(&h17, [Utf8("250101000000Z")]), Der(&h17, [Utf8("450101000000Z")])])
    owner = Der(&h30, [Der(&h30, [Bytes("06072a8648ce3d0201"), Bytes("06082a8648ce3d030107")]), Der(3, [Bytes("00"), point])])
    ' A serial number of eight bytes whose first is from 64 to 127: above zero, and no longer
    ' than it needs to be.
    serial = Sha256(point).Slice(0, 8)
    serial[0] = 64 + (serial[0] mod 64)
    tbs = Der(&h30, [Der(&hA0, [Bytes("020102")]), Der(2, [serial]), ecdsa, name, dates, name, owner])
    signature = CertSign(curve, key, tbs, invalid)
    cert = Der(&h30, [tbs, ecdsa, Der(3, [Bytes("00"), signature])])
    return {key: key, cert: cert, fingerprint: CertFingerprint(cert)}
end function

' An ECDSA signature of bytes with SHA-256, in DER. `nonce` is one made ahead of time
' (P256Nonce), or invalid to make one now.
function CertSign(curve as object, key as string, bytes as object, nonce as dynamic) as object
    digest = LCase(Sha256(bytes).ToHexString())
    signature = invalid
    while signature = invalid
        if nonce = invalid then nonce = CertNonce(curve)
        signature = P256Sign(curve, key, digest, nonce)
        nonce = invalid
    end while
    return DerSignature(signature)
end function

function CertNonce(curve as object) as object
    k = ""
    while not P256ValidKey(curve, k)
        k = LCase(RandomBytes(32).ToHexString())
    end while
    return P256Nonce(curve, k)
end function

' Whether a DER signature is the certificate's key's over bytes, with SHA-256.
function CertVerify(curve as object, cert as object, bytes as object, signature as object) as boolean
    point = CertPoint(cert)
    numbers = DerReadSignature(signature)
    if point = invalid or numbers = invalid then return false
    return P256Verify(curve, point, LCase(Sha256(bytes).ToHexString()), numbers.r, numbers.s)
end function

' What one handshake uses up, made ahead of time because each half is a second of
' arithmetic: a key pair for the exchange, and a nonce for the signature.
function CertSpare(curve as object) as object
    key = ""
    while not P256ValidKey(curve, key)
        key = LCase(RandomBytes(32).ToHexString())
    end while
    return {key: key, point: Bytes("04" + P256Public(curve, key)), nonce: CertNonce(curve)}
end function
