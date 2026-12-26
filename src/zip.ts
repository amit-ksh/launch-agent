// A minimal ZIP writer. Files are stored as they are, since JPEGs do not compress further.
import { crc32 } from "node:zlib";

export function zip(files: { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = [];
  const index: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of files) {
    const title = Buffer.from(name, "utf8");
    // Shared by both headers: version 2.0, UTF-8 names, no compression, 1 January 1980
    const info = Buffer.alloc(26);
    info.writeUInt16LE(20, 0);
    info.writeUInt16LE(0x0800, 2);
    info.writeUInt16LE(0x0021, 8);
    info.writeUInt32LE(crc32(data), 10);
    info.writeUInt32LE(data.length, 14);
    info.writeUInt32LE(data.length, 18);
    info.writeUInt16LE(title.length, 22);
    parts.push(Buffer.from("PK\x03\x04", "latin1"), info, title, data);

    const place = Buffer.alloc(14);
    place.writeUInt32LE(offset, 10);
    index.push(Buffer.from("PK\x01\x02\x14\x00", "latin1"), info, place, title);
    offset += 30 + title.length + data.length;
  }
  const directory = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1");
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}
