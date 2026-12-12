# Restore the cleaned RhenBasera database

This backup contains the local PostgreSQL database with 700 listings. Copy the passphrase file separately from the machine that created the backup. Keep the passphrase and decrypted dump private.

Use PostgreSQL 17 or newer and a fresh database. If the destination server lacks the `authenticated` role, create it first with `psql -d postgres -c 'CREATE ROLE authenticated NOLOGIN;'`.

From this directory, run the following commands with the passphrase file in your home directory.

```bash
set -e
umask 077
name=rhenbasera-local-clean-2026-12-12
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 \
  -pass "file:$HOME/$name.passphrase" \
  -in "$name.dump.enc" -out "$name.dump"
sha256sum -c "$name.dump.sha256"
createdb rhenbasera
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges \
  --dbname=rhenbasera "$name.dump"
```

The database contains R2 media references. The objects themselves remain in R2.
