"""Compare the whole x64 app bundle before and after adding an Authenticode signature."""

import argparse
import hashlib
from pathlib import Path
import struct


def payload_hash(path, signed):
    data = bytearray(path.read_bytes())
    pe_offset, = struct.unpack_from("<I", data, 0x3C)
    header = pe_offset + 24
    if (data[:2] != b"MZ" or data[pe_offset:pe_offset + 4] != b"PE\0\0"
            or struct.unpack_from("<H", data, pe_offset + 4)[0] != 0x8664
            or struct.unpack_from("<H", data, header)[0] != 0x20B
            or struct.unpack_from("<I", data, header + 108)[0] <= 4):
        raise ValueError("Expected a Windows x64 PE32+ executable with a security directory")
    # Signing updates the checksum and security directory, aligns the file, and appends the certificate.
    security = header + 112 + 4 * 8
    offset, size = struct.unpack_from("<II", data, security)
    if signed:
        if not size or offset < security + 8 or offset % 8 or offset + size != len(data):
            raise ValueError("Expected an embedded certificate table at the end of the signed EXE")
        del data[offset:]
    elif offset or size:
        raise ValueError("Expected an unsigned build")
    struct.pack_into("<I", data, header + 64, 0)
    struct.pack_into("<II", data, security, 0, 0)
    data.extend(bytes(-len(data) % 8))
    return hashlib.sha256(data).hexdigest()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exe", type=Path)
    parser.add_argument("--signed", action="store_true")
    arguments = parser.parse_args()
    print(payload_hash(arguments.exe, arguments.signed))
