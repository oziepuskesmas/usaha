-- iPaymu redirect payment: simpan URL halaman bayar & session id
ALTER TABLE orders ADD COLUMN payment_url TEXT DEFAULT '';
ALTER TABLE orders ADD COLUMN session_id TEXT DEFAULT '';
