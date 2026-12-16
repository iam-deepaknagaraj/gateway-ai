-- Automatic routes move to the ranking that follows each model's recent record. Routes you made yourself are untouched.
UPDATE "routes" SET "strategy" = 'adaptive' WHERE "auto" = true AND "strategy" = 'priority';--> statement-breakpoint
UPDATE "app_settings" SET "value" = replace("value", '"strategy":"priority"', '"strategy":"adaptive"') WHERE "key" = 'auto-routes';
