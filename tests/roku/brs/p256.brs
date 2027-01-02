' Does what tests/roku/p256.test.cjs asks of p256.brs and field.brs, one answer a line.

sub main(args as dynamic)
    input = ParseJson(ReadAsciiFile("pkg:/input.json"))
    c = P256New()
    for each job in input.jobs
        print "=> " + FormatJson({answer: Answer(c, job)})
    end for
end sub

' All ten limbs of a number, as 70 hexadecimal digits.
function Hex70(a as object) as string
    text = ""
    for i = 9 to 0 step -1
        limb% = a[i]
        text = text + Right("000000" + StrI(limb%, 16), 7)
    end for
    return LCase(text)
end function

function Answer(c as object, job as object) as dynamic
    op = job.op
    if op = "public" then return P256Public(c, job.key)
    if op = "shared" then return P256Shared(c, job.key, job.theirs)
    if op = "sign" then return P256Sign(c, job.key, job.digest, P256Nonce(c, job.k))
    if op = "verify" then return P256Verify(c, job.theirs, job.digest, job.r, job.s)
    if op = "valid" then return P256ValidKey(c, job.key)
    if op = "add" then
        return P256Hex(c, P256Add(c, P256Point(c, job.p), P256Point(c, job.q)))
    end if
    a = BigFromHex(job.a)
    if op = "FpSqr" then return Hex70(FpSqr(a))
    if op = "FnSqr" then return Hex70(FnSqr(a))
    if op = "zero" then return MontIsZero(c.f, a)
    if op = "canon" then return Hex70(MontCanon(c.f, a))
    b = BigFromHex(job.b)
    if op = "FpMul" then return Hex70(FpMul(a, b))
    if op = "FnMul" then return Hex70(FnMul(a, b))
    if op = "FpAdd" then return Hex70(FpAdd(a, b))
    if op = "FpSub2" then return Hex70(FpSub2(a, b))
    if op = "FpSub16" then return Hex70(FpSub16(a, b))
    if op = "FpSub32" then return Hex70(FpSub32(a, b))
    return invalid
end function
