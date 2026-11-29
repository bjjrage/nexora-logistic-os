CREATE TABLE merchant_transfers (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL, client_id TEXT NOT NULL, location_id TEXT NOT NULL,
 creator TEXT NOT NULL, manifest TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('PREPARED','TRANSIT','DIFFERENCE','RECEIVED','CANCELLED')),
 created_at TEXT NOT NULL, dispatched_at TEXT, received_at TEXT, receiver TEXT, revision TEXT NOT NULL,
 FOREIGN KEY(client_id,org_id) REFERENCES clients(id,org_id),
 FOREIGN KEY(location_id,org_id) REFERENCES inventory_locations(id,org_id)
);
CREATE INDEX merchant_transfers_client ON merchant_transfers(org_id,client_id,created_at);
