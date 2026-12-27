// roomSignaling.js: the room's protocol over a store (signalingStore.js: Firebase, or localStorage between tabs):
// presence, who hosts, and the encrypted SDP and ICE two pages need to connect to each other. Once they are connected
// the room is only needed for the next player to find it.
//
// The tree ({id} is derived from the code, roomCrypto.js; every SDP and ICE value is { iv, ct }, encrypted with the
// room's key):
//   rooms/{id}/meta                                     { created, lastUse, protocol }
//   rooms/{id}/host                                     the host's peerId (the lock)
//   rooms/{id}/presence/{peerId}                        { joinedAt }
//   rooms/{id}/connections/{clientId}/offer             host to client
//   rooms/{id}/connections/{clientId}/answer            client to host
//   rooms/{id}/connections/{clientId}/candidates/{key}  both ways: { from: 'host' | 'client', candidate }

import { deriveRoom, encryptValue, decryptValue } from './roomCrypto.js';
import { NET_PROTOCOL_VERSION } from './netProtocol.js';

export class RoomSignaling {
  /** @param {object} store FirebaseStore, LocalStorageStore, or anything with their interface */
  constructor(store) {
    this.store = store;
    /** The room's id in the store, null outside a room. */
    this.id = null;
    this.key = null;
  }

  _room(sub = '') {
    return sub ? `rooms/${this.id}/${sub}` : `rooms/${this.id}`;
  }

  /**
   * Find the room of a code and write this peer's presence.
   * @param {string} code the normalized code
   * @param {string} peerId
   */
  async enter(code, peerId) {
    if (this.store.connect) await this.store.connect();
    const { id, key } = await deriveRoom(code);
    this.id = id;
    this.key = key;
    await this.store.set(this._room(`presence/${peerId}`), { joinedAt: Date.now() });
    await this.store.removeOnDisconnect(this._room(`presence/${peerId}`));
    const now = Date.now();
    const meta = await this.store.get(this._room('meta'));
    if (!meta)
      await this.store.set(this._room('meta'), {
        created: now,
        lastUse: now,
        protocol: NET_PROTOCOL_VERSION,
      });
    else await this.store.update(this._room('meta'), { lastUse: now });
  }

  /**
   * Take the host lock. A lock whose holder has no presence is stale: it is cleared
   * together with the old connections. Resolves true when this peer is the host.
   */
  async claimHost(peerId) {
    const [holder, presence] = await Promise.all([
      this.store.get(this._room('host')),
      this.store.get(this._room('presence')),
    ]);
    if (holder && !(presence && presence[holder])) {
      await Promise.all([
        this.store.remove(this._room('host')),
        this.store.remove(this._room('connections')),
      ]);
    }
    let committed = holder === peerId;
    if (!committed) {
      const tx = await this.store.transaction(this._room('host'), (current) =>
        current ? undefined : peerId
      );
      committed = tx.committed;
    }
    if (committed) {
      await this.store.removeOnDisconnect(this._room('host'));
      await this.store.removeOnDisconnect(this._room('connections'));
    }
    return committed;
  }

  /** The host's peerId when a host holds the lock and is present, else null. */
  async liveHost() {
    const [holder, presence] = await Promise.all([
      this.store.get(this._room('host')),
      this.store.get(this._room('presence')),
    ]);
    return holder && presence && presence[holder] ? holder : null;
  }

  async leave(peerId, isHost) {
    if (!this.id) return;
    const removals = [this.store.remove(this._room(`presence/${peerId}`))];
    if (isHost) {
      removals.push(
        this.store.remove(this._room('host')),
        this.store.remove(this._room('connections'))
      );
    } else {
      removals.push(this.store.remove(this._room(`connections/${peerId}`)));
    }
    await Promise.all(removals);
  }

  watchPresenceAdded(cb) {
    return this.store.onChildAdded(this._room('presence'), (peerId) => cb(peerId));
  }

  watchPresenceRemoved(cb) {
    return this.store.onChildRemoved(this._room('presence'), (peerId) => cb(peerId));
  }

  // --- offer and answer ---

  async sendOffer(clientId, payload) {
    await this.store.set(
      this._room(`connections/${clientId}/offer`),
      await encryptValue(this.key, payload)
    );
  }

  watchOffer(clientId, cb) {
    return this._watchEncrypted(`connections/${clientId}/offer`, cb, 'offer');
  }

  async sendAnswer(clientId, payload) {
    await this.store.set(
      this._room(`connections/${clientId}/answer`),
      await encryptValue(this.key, payload)
    );
  }

  clearAnswer(clientId) {
    return this.store.remove(this._room(`connections/${clientId}/answer`));
  }

  watchAnswer(clientId, cb) {
    return this._watchEncrypted(`connections/${clientId}/answer`, cb, 'answer');
  }

  // --- ICE ---

  async sendCandidate(clientId, from, candidate) {
    await this.store.push(
      this._room(`connections/${clientId}/candidates`),
      await encryptValue(this.key, { from, candidate })
    );
  }

  /** cb(candidate) for the candidates written by `expectedFrom` ('host' or 'client'). */
  watchCandidates(clientId, expectedFrom, cb) {
    return this.store.onChildAdded(
      this._room(`connections/${clientId}/candidates`),
      async (_key, value) => {
        if (!value) return;
        let data;
        try {
          data = await decryptValue(this.key, value);
        } catch {
          return; // another room key, or tampered
        }
        if (data && data.from === expectedFrom) cb(data.candidate);
      }
    );
  }

  clearConnection(clientId) {
    return this.store.remove(this._room(`connections/${clientId}`));
  }

  _watchEncrypted(sub, cb, what) {
    return this.store.onValue(this._room(sub), async (value) => {
      if (!value) return;
      try {
        cb(await decryptValue(this.key, value));
      } catch (e) {
        console.warn(`WeedJS network: could not decrypt the ${what} (another room's key?):`, e);
      }
    });
  }
}
