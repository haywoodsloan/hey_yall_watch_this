// The Roku app's own BrightScript (`tv/roku/app/lib`) in a real room: stream-suite.cjs's
// tests, with the app's room and watch run in the simulator (brs.cjs) in the stand-in's place.
//
// The simulator is not a Roku, so nothing here says how fast a Roku is.
// Run with `node --test tests/roku/brs-stream.test.cjs`.
const {room} = require('./brs-room.cjs');

require('./stream-suite.cjs')(room, {patience: 3});
