import assert from "node:assert/strict";
import test from "node:test";

// Every playlist text is checked before hls.js reads it (torrent-tv/meta#588): only the tags the proxy writes, only
// durations a browser timer holds, 2^31 - 1 ms (2147483 s), and only lines of the forms the proxy and its ffmpeg write.
const refusalOf = async text => (await import("../public/domain/proxy-playlist.js")).playlistRefusal(text);

const media = (...lines) => `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:5\n#EXT-X-MEDIA-SEQUENCE:0\n${lines.join("\n")}\n`;
/** The attributes of the proxy's three lines that hold a list of them, in its order. */
const ATTRIBUTES = {
  "#EXT-X-MAP": ['URI="init.mp4"'],
  "#EXT-X-MEDIA": ["TYPE=AUDIO", 'GROUP-ID="aud"', 'NAME="Original"', 'LANGUAGE="en"', "AUTOSELECT=YES", "DEFAULT=YES", 'URI="a/1/index.m3u8"'],
  "#EXT-X-STREAM-INF": ["BANDWIDTH=4000000", "AVERAGE-BANDWIDTH=2000000", "RESOLUTION=1920x1080", 'AUDIO="aud"']
};
/** One of the three lines with the attributes given in place of those of the same name; `-NAME` leaves one out. */
const lineOf = (tag, ...changes) => `${tag}:${ATTRIBUTES[tag].filter(attribute => !changes.includes(`-${attribute.split("=")[0]}`))
  .map(attribute => changes.find(change => change.startsWith(`${attribute.split("=")[0]}=`)) ?? attribute).join(",")}`;
const soundtrack = (...changes) => lineOf("#EXT-X-MEDIA", ...changes);
const variant = (...changes) => `${lineOf("#EXT-X-STREAM-INF", ...changes)}\nv/1080/index.m3u8`;
const masterOf = (...lines) => `#EXTM3U\n#EXT-X-VERSION:7\n${lines.join("\n")}\n`;
const master = (name = "Original") => masterOf(soundtrack(`NAME="${name}"`), variant());

for (const [name, text] of [
  ["the proxy's media playlist of an fMP4 output", media("#EXT-X-PLAYLIST-TYPE:VOD", "#EXT-X-INDEPENDENT-SEGMENTS",
    '#EXT-X-MAP:URI="init.mp4"', "#EXTINF:4.170833,", "segment-00000.mp4", "#EXTINF:0.100000,", "segment-00001.mp4", "#EXT-X-ENDLIST")],
  ["the proxy's media playlist of an MPEG-TS output", media("#EXT-X-PLAYLIST-TYPE:VOD", "#EXT-X-INDEPENDENT-SEGMENTS",
    "#EXTINF:4.000000,", "segment-00000.ts", "#EXT-X-ENDLIST")],
  ["ffmpeg's playlist that is still growing", media("#EXT-X-INDEPENDENT-SEGMENTS", '#EXT-X-MAP:URI="init.mp4"',
    "#EXTINF:4.170833,", "segment-00003.mp4")],
  ["a master playlist with a soundtrack", master()],
  ["a soundtrack named with a number sign", master("Cut #EXTENDED #1")],
  ["a playlist whose first segment has a number past any duration", media("#EXTINF:4,", "segment-00000.mp4")
    .replace("SEQUENCE:0", "SEQUENCE:9000000000")],
  ["a master playlist of a film without a known picture size", "#EXTM3U\n#EXT-X-VERSION:7\n" +
    "#EXT-X-STREAM-INF:BANDWIDTH=400000,AVERAGE-BANDWIDTH=400000\nv/360/index.m3u8\n"],
  ["a soundtrack without a name and a language", masterOf(soundtrack('NAME=""', "-LANGUAGE", "DEFAULT=NO"), variant())],
  ["a variant with a soundtrack and without a picture size", masterOf(soundtrack(), variant("-RESOLUTION"))],
  ["a variant without a soundtrack", masterOf(variant("-AUDIO"))],
  ["a variant that names the group, without a soundtrack", masterOf(variant())],
  ["a media playlist and a variant without a soundtrack in one text", media("#EXTINF:4,", "segment-00000.mp4", variant("-AUDIO"))],
  ["two soundtracks after two variants", masterOf(variant(), variant("BANDWIDTH=1"), soundtrack(), soundtrack("DEFAULT=NO"))],
  ["a soundtrack named with a comma and an equals sign", master("a, b=c")],
  ["ffmpeg's finished playlist of MPEG-TS pieces", "#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:5\n#EXT-X-MEDIA-SEQUENCE:3\n" +
    "#EXT-X-INDEPENDENT-SEGMENTS\n#EXTINF:4.000000,\nsegment-00003.ts\n#EXTINF:5.000000,\nsegment-00004.ts\n#EXT-X-ENDLIST\n"],
  ["a growing playlist whose last piece is 0.001 s", media("#EXTINF:4.170833,", "segment-00000.mp4", "#EXTINF:0.001000,", "segment-00001.mp4")],
  ["a duration without a comma", media("#EXTINF:4", "segment-00000.mp4")],
  ["a duration that begins with its point", media("#EXTINF:.5,", "segment-00000.mp4")],
  ["a duration that ends with its point", media("#EXTINF:4.,", "segment-00000.mp4")],
  ["a soundtrack with an empty language", masterOf(soundtrack('LANGUAGE=""'), variant())],
  ["an address of two names", media("#EXTINF:4,", "360/segment-00000.mp4")],
  ["names with a capital letter, a dash or an underscore first and dots inside", media("#EXTINF:4,", "-a/_B-1/C..d_e.mp4")],
  ["a duration with a title of any text", media("#EXTINF:4,a title, with = and \"", "segment-00000.mp4")],
  ["a comment", media("# made by the proxy, in two words", "#EXTINF:4,", "segment-00000.mp4")],
  ["empty lines", media("", "#EXTINF:4,", "", "segment-00000.mp4", "", "")],
  ["lines that end with a carriage return too", `${media("#EXTINF:4,", "segment-00000.mp4")}${master()}`.replaceAll("\n", "\r\n")],
  ["a comment and an empty line that end with a carriage return too", media("# made by the proxy\r", "\r", "#EXTINF:4,", "segment-00000.mp4")],
  ["a last line without an end", media("#EXTINF:4,", "segment-00000.mp4").trimEnd()],
  ["an empty text", ""]
]) {
  test(`${name} is accepted`, async () => {
    assert.equal(await refusalOf(text), null);
  });
}

for (const tag of ["#EXT-X-SKIP", "#EXT-X-DEFINE", "#EXT-X-PART", "#EXT-X-DATERANGE", "#EXT-X-BYTERANGE",
  // A name that only begins as an accepted one, and one that is only the beginning.
  "#EXT-X-MAP2", "#EXT-X-"]) {
  test(`a playlist with ${tag} is refused and the tag named`, async () => {
    const reason = await refusalOf(media(`${tag}:X=1`, "#EXTINF:4,", "segment-00000.mp4"));
    assert.ok(reason?.includes(tag), String(reason));
  });
}

test("a tag in the middle of a line is refused", async () => {
  for (const line of ["#EXTINF:4,title #EXT-X-SKIP:SKIPPED-SEGMENTS=9", "segment-00000.mp4#EXT-X-SKIP:SKIPPED-SEGMENTS=9"]) {
    assert.ok((await refusalOf(media(line)))?.includes("#EXT-X-SKIP"), line);
  }
});

// hls.js reads what follows such a tag as the tag's own, whatever the line is.
for (const [name, text, tag] of [
  ["a comment", media(`# made with #EXT-X-MEDIA:${"a".repeat(40)}`, "#EXTINF:4,", "segment-00000.mp4"), "#EXT-X-MEDIA"],
  ["a comment, right after its number sign", media("##EXTINF:4,", "segment-00000.mp4"), "#EXTINF"],
  ["a comment, after a carriage return alone", media("# made\r#EXT-X-ENDLIST", "#EXTINF:4,", "segment-00000.mp4"), "#EXT-X-ENDLIST"],
  ["an address", media("#EXTINF:4,", "segment-00000.mp4#EXT-X-VERSION:7"), "#EXT-X-VERSION"],
  ["the title of a segment", media('#EXTINF:4,title #EXT-X-MAP:URI="init.mp4"', "segment-00000.mp4"), "#EXT-X-MAP"],
  ["the name of a soundtrack", master("Cut #EXTM3U"), "#EXTM3U"],
  ["the first line", `# made #EXT-X-STREAM-INF:BANDWIDTH=1\n${master()}`, "#EXT-X-STREAM-INF"],
  ["the text, after its first character", `#${master()}`, "#EXTM3U"]
]) {
  test(`a tag the proxy writes, inside ${name}, is refused and named`, async () => {
    const reason = await refusalOf(text);
    assert.ok(reason?.includes(tag), String(reason));
  });
}

for (const tag of ["#EXTINF", "#EXT-X-TARGETDURATION"]) {
  test(`${tag} of 2147483 s is accepted and of 2147484 s refused`, async () => {
    const listing = seconds => media("#EXTINF:4,", "segment-00000.mp4", `${tag}:${seconds}`, "segment-00001.mp4");
    assert.equal(await refusalOf(listing("2147483")), null);
    // hls.js reads a number after spaces too.
    for (const stated of ["2147483.5", "2147484", " 2147484", "2147484.5"]) {
      const reason = await refusalOf(listing(stated));
      for (const part of [tag, stated.trim(), "2147483"]) assert.ok(reason?.includes(part), `${part} in ${reason}`);
    }
  });
}

test("a tag's name is cut at 32 characters in the reason", async () => {
  const reason = await refusalOf(media(`#EXT-X-${"A".repeat(400)}`));
  assert.equal(/#EXT-X-A+/.exec(reason)?.[0].length, 32, reason);
});

test("a stated duration is cut at 32 characters in the reason", async () => {
  const reason = await refusalOf(media(`#EXTINF:${"9".repeat(400)},`, "segment-00000.mp4"));
  assert.equal(/9+/.exec(reason)?.[0].length, 32, reason);
});

for (const [name, line] of [
  ["of spaces", "   "],
  ["of tabs", "\t".repeat(40)],
  ["with an address that holds a space", "a segment that is not named by the proxy.mp4"],
  ["with a space before an address", " segment-00000.mp4"],
  ["with a space after an address", "segment-00000.mp4 "],
  ["with a duration and spaces after it", `#EXTINF:4${" ".repeat(40)}`],
  ["with a space before its duration", "#EXTINF: 4,"],
  ["with a duration that is no number", "#EXTINF:four,"],
  ["with an empty duration", "#EXTINF:,"],
  ["with a duration tag alone", "#EXTINF"],
  ["with attributes without an equals sign", `#EXT-X-MEDIA:${"a".repeat(40)}`],
  ["with an attribute's name alone", "#EXT-X-MAP:URI"],
  ["with a space in a value without quotes", "#EXT-X-STREAM-INF:BANDWIDTH=400 000,AVERAGE-BANDWIDTH=400000"],
  ["with two attributes and no comma between them", soundtrack().replace('",LANGUAGE', '"LANGUAGE')],
  ["with an attribute whose quote stays open", soundtrack().slice(0, -1)],
  ["with an attribute the proxy does not write", `${lineOf("#EXT-X-STREAM-INF")},CODECS="mp4a.40.2"`],
  ["with a space between two attributes", "#EXT-X-STREAM-INF:BANDWIDTH=400000, AVERAGE-BANDWIDTH=400000"],
  ["with a comma after the last attribute", `${lineOf("#EXT-X-STREAM-INF")},`],
  ["with a map without attributes", "#EXT-X-MAP:"]
]) {
  test(`a line ${name} is refused, and the reason has its first 32 characters`, async () => {
    for (const text of [media("#EXTINF:4,", "segment-00000.mp4", line, "#EXTINF:4,", "segment-00001.mp4"), `#EXTM3U\r\n${line}\r\n`]) {
      const reason = await refusalOf(text);
      assert.ok(reason?.includes(line.slice(0, 32)), String(reason));
      if (line.length > 32) assert.ok(!reason.includes(line.slice(0, 33)), reason);
    }
  });
}

// hls.js takes the names before each `..` out one by one, and looks for the soundtracks of each variant's group.
for (const [name, line] of [
  ["`..` in the middle", "v/../index.m3u8"],
  ["`..` at its start", "../index.m3u8"],
  ["`..` at its end", "v/.."],
  ["`.` in the middle", "v/./index.m3u8"],
  ["`.` alone", "."],
  ["a name that begins with a point", ".index.m3u8"],
  ["a query", "v/360/index.m3u8?a=1"],
  ["a number sign", "v/360/index.m3u8#a"],
  ["a scheme", "http://localhost/index.m3u8"],
  ["a scheme without a host", "data:index.m3u8"],
  ["a host", "//localhost/index.m3u8"],
  ["a slash at its start", "/v/index.m3u8"],
  ["a slash at its end", "v/360/"],
  ["two slashes together", "v//index.m3u8"],
  ["four names", "v/360/a/index.m3u8"],
  ["an encoded point", "v/%2e%2e/index.m3u8"],
  ["an encoded letter", "v/a%62/index.m3u8"],
  ["a backslash", "v\\index.m3u8"],
  ["a letter that is not ASCII", "v/360/ind\u00e9x.m3u8"]
]) {
  test(`an address with ${name} is refused, also as a URI`, async () => {
    for (const refused of [line, soundtrack(`URI="${line}"`)]) {
      const reason = await refusalOf(media("#EXTINF:4,", refused));
      assert.ok(reason?.includes(refused.slice(0, 32)), `${refused}: ${reason}`);
    }
  });
}

// The proxy and its ffmpeg name one init file, and hls.js compares its address once for each new piece.
for (const [name, address] of [
  ["another plain name", "other.mp4"],
  ["`init.mp4` inside a folder", "v/init.mp4"],
  ["a longer name that begins with `init.mp4`", "init.mp4.bak"],
  ["`init.mp4` with another character for its point", "initxmp4"]
]) {
  test(`a map with ${name} is refused`, async () => {
    const line = lineOf("#EXT-X-MAP", `URI="${address}"`);
    const reason = await refusalOf(media(line, "#EXTINF:4,", "segment-00000.mp4"));
    assert.ok(reason?.includes(line.slice(0, 32)), String(reason));
  });
}

for (const [tag, attributes] of [
  ["#EXT-X-MAP", ["URI=init.mp4", 'URI=""', 'URI=init.mp4"', 'URI="init.mp4']],
  ["#EXT-X-MEDIA", ['GROUP-ID="b"', 'GROUP-ID="aud2"', "GROUP-ID=aud", 'GROUP-ID=""', "TYPE=VIDEO", "TYPE=SUBTITLES", 'TYPE="AUDIO"', "TYPE=AUDIO2",
    "NAME=Original", "LANGUAGE=en", "AUTOSELECT=MAYBE", 'AUTOSELECT="YES"', "DEFAULT=1", 'DEFAULT="YES"', "DEFAULT=", "URI=index.m3u8", 'URI=""']],
  ["#EXT-X-STREAM-INF", ['AUDIO="b"', 'AUDIO="aud2"', "AUDIO=aud", "BANDWIDTH=", "BANDWIDTH=-1", "BANDWIDTH=4.5", 'BANDWIDTH="4"', "AVERAGE-BANDWIDTH=a",
    "AVERAGE-BANDWIDTH=", "RESOLUTION=640", "RESOLUTION=640x", "RESOLUTION=x360", "RESOLUTION=640X360", 'RESOLUTION="640x360"']]
]) {
  for (const attribute of attributes) {
    test(`${tag} with ${attribute} is refused`, async () => {
      const reason = await refusalOf(media(lineOf(tag, attribute)));
      assert.ok(reason?.includes(lineOf(tag, attribute).slice(0, 32)), String(reason));
    });
  }
}

/** Every form of one of the three lines that has the proxy's attributes and is not the proxy's line. */
function* otherLines(tag) {
  const own = ATTRIBUTES[tag];
  for (const [index, attribute] of own.entries()) {
    const name = attribute.split("=")[0];
    // The language, the picture size and the group can be missing; a map without its address is above.
    if (!["LANGUAGE", "RESOLUTION", "AUDIO"].includes(name) && own.length > 1) yield [`without ${name}`, own.toSpliced(index, 1)];
    yield [`with ${name} twice`, own.toSpliced(index, 0, attribute)];
    if (index > 0) yield [`with ${name} before ${own[index - 1].split("=")[0]}`, own.toSpliced(index - 1, 2, attribute, own[index - 1])];
  }
  yield ["with an attribute of another line", [...own, tag === "#EXT-X-MEDIA" ? "BANDWIDTH=1" : 'NAME="a"']];
}
// hls.js goes over every variant for a soundtrack whose group none of them names, so no attribute may be missing.
for (const tag of Object.keys(ATTRIBUTES)) {
  for (const [name, attributes] of otherLines(tag)) {
    test(`${tag} ${name} is refused`, async () => {
      const line = `${tag}:${attributes.join(",")}`;
      const reason = await refusalOf(media(line));
      assert.ok(reason?.includes(line.slice(0, 32)), String(reason));
    });
  }
}

test("a soundtrack that is not chosen by itself is refused", async () => {
  assert.equal(typeof await refusalOf(masterOf(soundtrack("AUTOSELECT=NO"), variant())), "string");
});

for (const [name, ...lines] of [
  ["before it", variant("-AUDIO"), soundtrack()],
  ["after it", soundtrack(), variant("-AUDIO")],
  ["after a variant that names it", soundtrack(), variant(), variant("-AUDIO")],
  ["before a variant that names it", variant("-AUDIO"), variant(), soundtrack()],
  ["without a picture size", soundtrack(), variant("-AUDIO", "-RESOLUTION")],
  ["beside a soundtrack that is not the default", soundtrack("DEFAULT=NO"), variant("-AUDIO")]
]) {
  test(`a soundtrack and a variant that names no group, ${name}, are refused`, async () => {
    for (const text of [masterOf(...lines), masterOf(...lines).replaceAll("\n", "\r\n")]) assert.equal(typeof await refusalOf(text), "string", text);
  });
}

// hls.js ends a line at these too, and reads what follows as a line of its own.
for (const [name, end] of [["a carriage return alone", "\r"], ["U+2028", "\u2028"], ["U+2029", "\u2029"]]) {
  for (const [place, text] of [
    ["in a comment", media(`# made${end}by the proxy`, "#EXTINF:4,", "segment-00000.mp4")],
    ["at the end of a comment, before the end of its line", media(`# made${end}\r`, "#EXTINF:4,", "segment-00000.mp4")],
    ["after a tag", media(`#EXT-X-INDEPENDENT-SEGMENTS${end} `, "#EXTINF:4,", "segment-00000.mp4")],
    ["in the name of a soundtrack", master(`a,${end}b`)],
    ["in the language of a soundtrack", masterOf(soundtrack(`LANGUAGE="e${end}n"`), variant())],
    ["at the end of the text", `${media("#EXTINF:4,", "segment-00000.mp4")}#EXT-X-ENDLIST${end}`]
  ]) {
    test(`${name} ${place} is refused`, async () => {
      assert.equal(typeof await refusalOf(text), "string");
    });
  }
}

test("a line end of hls.js is named, also in a line of another form", async () => {
  for (const end of ["\r", "\u2028", "\u2029"]) {
    const reason = await refusalOf(media("#EXTINF:4,", `two words${end}.`));
    assert.match(String(reason), /carriage return.*U\+2028.*U\+2029/);
  }
});

test("a variant of another form beside a soundtrack is named by its line", async () => {
  const line = lineOf("#EXT-X-STREAM-INF", 'AUDIO="b"');
  const reason = await refusalOf(masterOf(soundtrack(), line, "v/1080/index.m3u8"));
  assert.ok(reason?.includes(line.slice(0, 32)), String(reason));
});

test("a control character of the line but the tab is a question mark in the reason", async () => {
  const reason = await refusalOf(media("two\u0000words\u001b[31m\tand\u007f\u0085more\u000b."));
  assert.ok(reason?.endsWith("two?words?[31m\tand??more?."), JSON.stringify(reason));
});

test("a tag the proxy does not write is named, also after a line of another form", async () => {
  const reason = await refusalOf(media("two words", "#EXT-X-SKIP:SKIPPED-SEGMENTS=9"));
  assert.ok(reason?.includes("#EXT-X-SKIP"), String(reason));
});
