-- Meta moved its API: existing rows still point at the old Llama address.
UPDATE "providers" SET "base_url" = 'https://api.meta.ai/v1', "name" = 'Meta Model API' WHERE "base_url" = 'https://api.llama.com/compat/v1' AND NOT EXISTS (SELECT 1 FROM "providers" WHERE "name" = 'Meta Model API');
