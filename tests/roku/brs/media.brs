' Runs what a watch brings through the app's feed (feed.brs) for tests/roku/media.test.cjs,
' and gives back what each reader of it was written.
'
' The input is {items, readers}. An item is a configuration {config, layer}, a picture
' {picture: hex, layer, key, now}, a sound {sound: hex, now}, or a tick {tick: now}: a
' picture's and a sound's hex is the body as a watch opens it, the stamp's eight bytes
' first. `readers` lists, for each reader that takes the stream up late, the number of the
' item it joins before. A reader also joins each program as it begins. Each reader's bytes
' come back in pieces: {reader, program, late, base64}, and at the end {done, counts}.
'
' With {split: [hex, ...], from}, it says instead where each picture's units lie and what the
' picture is with a length before each: {units: [[at, size, kind], ...], sample}.

sub main(args as dynamic)
    input = ParseJson(ReadAsciiFile("pkg:/input.json"))
    if input.split <> invalid then
        for each digits in input.split
            data = Bytes(digits)
            units = AnnexUnits(data, input.from)
            found = []
            for each unit in units
                found.Push([unit.at, unit.size, unit.kind])
            end for
            print "=> "; FormatJson({units: found, sample: LCase(AvcSample(data, units).ToHexString())})
        end for
        return
    end if
    rig = {
        readers: []
        feed: invalid
        Reader: RigReader
        FeedProgram: RigFeedProgram
    }
    rig.feed = FeedNew(rig)
    late = {}
    for each index in input.readers
        late[index.ToStr()] = true
    end for
    count = 0
    for each item in input.items
        if late.DoesExist(count.ToStr()) then rig.feed.Join(rig.Reader(true))
        count = count + 1
        if item.config <> invalid then
            rig.feed.Config(item.layer, item.config)
        else if item.picture <> invalid then
            plain = Bytes(item.picture)
            rig.feed.Tick(item.now)
            rig.feed.Picture({layer: item.layer, key: item.key, stamp: Float64LE(plain, 0), bytes: plain, at: 8})
        else if item.sound <> invalid then
            plain = Bytes(item.sound)
            rig.feed.Tick(item.now)
            rig.feed.Sound({stamp: Float64LE(plain, 0), bytes: plain, at: 8}, item.now)
        else if item.tick <> invalid then
            rig.feed.Tick(item.tick)
        end if
    end for
    for each reader in rig.readers
        at = 0
        size = reader.held.Count()
        while at < size
            piece = reader.held.Slice(at, at + 30000)
            print "=> "; FormatJson({reader: reader.id, program: reader.program, late: reader.late, finished: reader.finished, base64: piece.ToBase64String()})
            at = at + 30000
        end while
    end for
    print "=> "; FormatJson({done: true, counts: rig.feed.counts, programs: rig.feed.program})
end sub

function RigReader(late as boolean) as object
    reader = {
        id: m.readers.Count() + 1
        program: m.feed.program
        late: late
        finished: false
        held: CreateObject("roByteArray")
        Write: ReaderWrite
        Finish: ReaderFinish
    }
    m.readers.Push(reader)
    return reader
end function

sub ReaderWrite(block as object)
    m.held.Append(block)
end sub

sub ReaderFinish()
    m.finished = true
end sub

sub RigFeedProgram(feed as object, number as integer)
    feed.Join(m.Reader(false))
end sub
