const ROOT = 'gtav-voice-converter';

const root = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(ROOT, { create: true });

export async function openFolder(name) {
  return new Folder(await (await root()).getDirectoryHandle(name, { create: true }));
}

export async function deleteFolder(name) {
  await (await root()).removeEntry(name, { recursive: true });
}

export async function listFolders() {
  const names = [];
  for await (const [name, handle] of (await root()).entries()) if (handle.kind === 'directory') names.push(name);
  return names;
}

class Folder {
  constructor(handle) {
    this.handle = handle;
  }

  async files() {
    const names = [];
    for await (const name of this.handle.keys()) names.push(name);
    return names;
  }

  async file(name) {
    return (await this.handle.getFileHandle(name)).getFile();
  }

  async bytes(name) {
    return new Uint8Array(await (await this.file(name)).arrayBuffer());
  }

  async writer(name) {
    const access = await (await this.handle.getFileHandle(name, { create: true })).createSyncAccessHandle();
    access.truncate(0);
    let at = 0;
    return {
      write(bytes) {
        const done = access.write(bytes, { at });
        if (done !== bytes.length) throw new Error('the disk is full');
        at += done;
      },
      close() {
        access.flush();
        access.close();
        return at;
      },
    };
  }

  async put(name, bytes) {
    const writer = await this.writer(name);
    try {
      writer.write(bytes);
    } finally {
      writer.close();
    }
  }

  async mark(name) {
    await this.handle.getFileHandle(name, { create: true });
  }

  async remove(name) {
    await this.handle.removeEntry(name);
  }
}

export const wrap = (file) => ({
  key: `${file.name} ${file.size} ${file.lastModified}`,
  size: file.size,
  read: async (at, length) => new Uint8Array(await file.slice(at, at + length).arrayBuffer()),
});
