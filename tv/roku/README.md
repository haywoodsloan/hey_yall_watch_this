# The Roku app

An app for Roku players and Roku TVs. A Roku has no browser and no WebRTC, so the app is a room
member of its own, written in BrightScript: it joins through the same server as a page, connects
to the people in the room directly, opens the streams itself, and hands them to Roku's player.
No server ever holds a room's keys for it.

It only watches. It shows one shared screen at a time with that screen's sound, and it plays no
voices, because Roku plays one stream at a time.

It has never run on a real Roku. Every test runs it in a simulator against real pages
([what isn't known](#what-isnt-known-or-built)), and **Test this Roku** exists to find out the
rest.

## Put it on a Roku

The app isn't in Roku's store. A Roku in developer mode takes one app at a time from a computer
on the same network.

1. Build the package: `node tv/roku/tools/package.mjs`. It writes `tv/roku/out/hywt-roku.zip`.
2. Follow Roku's guide to
   [turn on developer mode](https://developer.roku.com/dev/docs/developer-setup), which asks
   you to enroll in Roku's developer program first. On the remote, press Home three times, Up
   twice, then Right, Left, Right, Left, Right. The Roku shows its address, asks you to accept
   its developer terms, and has you choose a password. Then it restarts.
3. On the computer, open `http://<the Roku's address>` and sign in as `rokudev` with that
   password.
4. Select **Upload**, choose `hywt-roku.zip`, and install it. The app starts, and stays at the
   end of the Roku's home screen.

Installing again replaces it. The Roku answers a package identical to the one it has with an
error, and keeps the one it has.

## Use it

Type the room's code on the grid with the arrows and OK, and select **Join**. Play joins too,
and Rewind or Instant Replay deletes a character. A room with a password asks for it on Roku's
own keyboard. A password takes a Roku a while, because the page's 200,000 rounds are slow in
BrightScript.

In a room, Left and Right change between shared screens, and Back leaves.

When the app loses the server, the screen that plays carries on, because it comes from its
sharer and not through the server. The app tries the server again by itself, and the room's
line says **Reconnecting…** meanwhile. After two minutes without the server it returns to the
code.

## Test this Roku

The key beside **Join** measures the Roku and needs no room. It lists the model and what its
chip decodes, times the arithmetic a connection and a password need, times opening a stream,
and reaches the site. Then it gives Roku's player a test clip through the same path a share
takes: a bar that crosses a small picture every two seconds, with a beep as it sets off. It
says whether the player started, after how long, how far behind it runs, and what it read. Where
the clip fails with its sound, it tries the picture alone.

A photo of the finished screen holds every answer. While the clip plays, look for a bar that
moves smoothly and a beep that comes as the bar sets off.

## Read what it prints

The app prints a line for each thing that happens, and a crash with its place. None holds a
room code, a name, or a password.

```sh
telnet <the Roku's address> 8085
```

To point a sideloaded app at a server on your own computer:

```sh
curl -d '' 'http://<the Roku's address>:8060/launch/dev?site=http://<your computer>:8080'
```

Only a sideloaded app takes that. One from a store always uses the site.

## How it works

| Part | Role |
| --- | --- |
| `app/source/main.brs` | Opens the one scene. |
| `app/components/Home` | Everything on the screen and the remote, on the render thread: the code grid, the room, the player, and the test's lines. It holds none of the network code. |
| `app/components/Work` | The network thread. It runs the stage and the test, and catches an error so the screen can say it. |
| `app/lib/stage.brs` | One room's visit: which screen shows, and when to change. |
| `app/lib/room.brs`, `keys.brs`, `watch.brs` | Signaling, the room's keys, and taking a stream. |
| `app/lib/net.brs`, `peer.brs`, `ice.brs`, `stun.brs`, `dtls.brs`, `sctp.brs`, `cert.brs` | A WebRTC data channel by hand, all connections on one UDP socket. `net.brs` also asks the room's STUN server which address that socket has from outside the home. |
| `app/lib/turn.brs` | A relay address on the room's TURN server, for a router that allows nothing else. |
| `app/lib/p256.brs`, `field.brs`, `crypto.brs`, `bytes.brs` | The P-256 curve, key derivation, and AES-GCM. `tools/field.mjs` writes `field.brs`. |
| `app/lib/h264.brs`, `mkv.brs`, `feed.brs`, `serve.brs` | The stream as live Matroska, served to Roku's player from the Roku's own `127.0.0.1`. |
| `app/lib/bench.brs`, `clip.brs`, `app/test/clip.bin` | **Test this Roku**. `tools/clip.mjs` makes the clip (needs ffmpeg). |
| `app/lib/site.brs` | The site's address, and finding its server through the site's page. |
| `ref/` | The same network code in Node. It was written first, against real Chromium, and the BrightScript is held to it. |
| `tools/package.mjs`, `tools/art.cjs` | The package, the same bytes each time, and the icon and opening picture. |

To a sharer's page the app is a viewer from before lanes, reports, and call audio. Its hello
says `tv`, `no_av1`, `no_hevc`, and `no_1440`, so it only ever gets H.264.

Behind a home router, the Roku's own address means nothing to a page in another home. The app
asks the room's STUN server (the site's own) which address and port its socket has from
outside, and names that to each member, in its description or by itself when the answer comes
later. Both ends then send to each other's outside address, which opens both routers. One
answer serves every connection, because they share the socket.

Some routers give a socket another outside port for every place it sends to, so the address
the STUN server saw is no use to a page. For those the app also holds a relay address on the
room's TURN server, with the pass from the room's welcome, and names it the same way. The
site's TURN server only passes between two of its own relay addresses, so a relayed stream
goes from the page's relay address to the Roku's. The Roku keeps its relay address from one
room to the next, and lets it lapse ten minutes after the last.

What goes by the relay counts against the Roku's address, as a page's does
([the relay allowance](../../docs/security.md#the-relay-allowance)). So the app tries the
direct ways first, keeps trying them once a second while a stream is on the relay, and moves
to the first one that works.

A socket to the server that drops or goes silent is opened again, as
[a page's is](../../docs/protocol.md#staying-connected). The app asks for its place back with
the token from its last welcome, and keeps its member id, its connections, and its streams.
Where the server no longer holds the place, it joins again as a new member with the password
it joined with, and watches the screen again.

## Test it

```sh
npm ci --prefix tv/roku        # the simulator and the syntax checker
npm run test:roku              # every Roku test, over ten minutes
node --test tests/roku/app.test.cjs   # the whole app, worked by the remote
sudo -E env "PATH=$PATH" npm run test:roku:net   # two homes with real routers (Linux, root, coturn)
```

The tests run the BrightScript in [brs-node](https://github.com/lvcabral/brs-engine), a
simulator with real sockets, against real Chromium pages in real rooms on the real server, and
read what the app serves with ffmpeg. `tests/roku/brs-lint.test.cjs` catches the mistakes
BrightScript makes easy, and runs the syntax checker over the app (`bsconfig.json`).

### BrightScript traps

- Names have no case. A variable, a parameter, or a `catch` name spelled like a function hides
  it, and two keys of an object that differ only in case are one.
- Reserved words can't be names: `box`, `to`, `pos`, `next`, `type`, `end`, `step`, `stop`,
  `run`, `tab`, and `each`. The simulator's parser says so. The syntax checker doesn't.
- A whole number of ten digits or more is floating-point unless it ends in `&`.
- There's no XOR operator, no `>>` on 64-bit numbers, and `and` and `or` evaluate both sides.
- Two objects can't be compared with `=`.
- A Roku sorts an object's keys. The simulator keeps the order they were added in.

## How fast a Roku has to be

No Roku has run the app, so this is an estimate. A copy of the simulator that counts what the
BrightScript does (statements, operators, calls, and objects made, by function) played real
shares, and each kind of work was priced with
[bsbench](https://rokucommunity.github.io/bsbench/), which times BrightScript's operations on
real Rokus every night. The kit is in the project's files (`roku-app/speed/`), and `HYWT_BRS`
names the counting copy to any Roku test.

| What the BrightScript takes | Ultra (4850X) | Premiere (4620X) | Streaming Stick (3800X) | Express (3960X) |
| --- | --- | --- | --- | --- |
| The small picture (720p30), of one core | 4% | 6% | 7% | 6% |
| 1080p30 | 6% | 9% | 10% | 10% |
| 1080p60 | 9% | 14% | 17% | 15% |
| 1080p60 at twice its bits, the most a share sends | 16% | 25% | 30% | 28% |
| The arithmetic of one connection | 0.6 s | 1.0 s | 1.2 s | 1.1 s |
| A room's password | 1.6 s | 2.5 s | 3.0 s | 2.7 s |

- A stream's work grows with its packets, not its pixels: the code never loops over a
  picture's bytes. Keep it that way.
- Half of a stream's cost is operations bsbench times, two fifths are priced from its nearest
  tests, and a tenth (reading and writing sockets) is a guess. Take the table as right within
  a factor of two.
- It leaves out what isn't BrightScript: AES and SHA-1 by the byte, and Roku's player.
- The oldest models that still get updates have chips about half as fast as the Premiere's.
  Nothing times them.
- A connection's arithmetic runs in four parts of about 0.3 s on a small Roku, and nothing is
  read from the network during one.
- The simulator's own speed says little. Against an Express it is three times slower at
  arithmetic, as fast at calls, and three times faster at making objects, and its sockets keep
  it busy whatever the app does.

## What isn't known or built

The simulator isn't a Roku. Its player plays nothing, and its speed isn't a Roku's.

| Question | Where it stands |
| --- | --- |
| Does Roku's player take live Matroska from the Roku itself, with Opus sound, and how far behind? | Unknown. ffmpeg reads it. HLS is the fallback, and isn't built. |
| Is BrightScript fast enough on a small stick? | By [the estimate](#how-fast-a-roku-has-to-be), with room to spare. No Roku has run it. |
| Does a Roku's WebSocket reach the server? | Unknown. The app states the site as its `Origin`, which the server asks for. |
| Can it connect through any router? | Through every kind the tests have: directly through ordinary home routers, and by the site's TURN server through one that opens for no STUN answer. A network that blocks UDP needs the relay, which the app doesn't have. |
| Does a relay address last a whole evening? | In a 12-minute run it outlasted the 10 minutes the server gives it. The tests only hold that the server takes the asking again. |
| Does a stream survive its direct way dying? | No. The app doesn't move a stream back to the relay. The connection is made again. |
| Does it come back after the connection to the server drops? | Yes, in the simulator. Whether a Roku's WebSocket says that it dropped is unknown, so the app also counts 10 seconds of silence as a drop. |
| Are stream seals checked? | Key boxes and configurations are. Pictures and sounds are opened unchecked, to keep up. |
