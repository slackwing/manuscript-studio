package main

import (
	"context"
	"log"

	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/config"
	"github.com/slackwing/manuscript-studio/internal/database"
)

// admin-upsert upserts the admin user (bcrypted) and grants access to every
// configured manuscript. Idempotent.
func main() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("Failed to load configuration: %v", err)
	}

	if cfg.Auth.AdminUsername == "" || cfg.Auth.AdminPassword == "" {
		log.Fatalf("auth.admin_username and auth.admin_password must be set in config")
	}
	if err := auth.ValidatePassword(cfg.Auth.AdminPassword); err != nil {
		log.Fatalf("auth.admin_password: %v", err)
	}

	ctx := context.Background()
	pool, err := database.Connect(ctx, cfg.Database)
	if err != nil {
		log.Fatalf("Failed to connect to database: %v", err)
	}
	defer pool.Close()

	hash, err := auth.HashPassword(cfg.Auth.AdminPassword)
	if err != nil {
		log.Fatalf("Failed to hash admin password: %v", err)
	}

	upsertUser := `
		INSERT INTO "user" (username, password_hash, role, site_admin)
		VALUES ($1, $2, 'author', true)
		ON CONFLICT (username) DO UPDATE
		    SET password_hash = EXCLUDED.password_hash, site_admin = true
	`
	if _, err := pool.Exec(ctx, upsertUser, cfg.Auth.AdminUsername, hash); err != nil {
		log.Fatalf("Failed to upsert admin user: %v", err)
	}
	log.Printf("Upserted admin user: %s", cfg.Auth.AdminUsername)

	// Legacy grant kept for pre-038 installs mid-upgrade (liquibase runs
	// right before us, but belt-and-suspenders costs one idempotent insert).
	grantAccess := `
		INSERT INTO manuscript_access (username, manuscript_name)
		VALUES ($1, $2)
		ON CONFLICT (username, manuscript_name) DO NOTHING
	`
	// v3 (PERMISSIONS_PLAN): access = role rows. The install admin gets the
	// full power set on every config manuscript — it's the operator.
	grantRole := `
		INSERT INTO role (username, manuscript_id, role)
		SELECT $1, manuscript_id, $3 FROM manuscript WHERE name = $2
		ON CONFLICT DO NOTHING
	`
	for _, m := range cfg.Manuscripts {
		if _, err := pool.Exec(ctx, grantAccess, cfg.Auth.AdminUsername, m.Name); err != nil {
			log.Fatalf("Failed to grant admin access to %s: %v", m.Name, err)
		}
		for _, role := range []string{"admin", "author", "editor", "pointer"} {
			if _, err := pool.Exec(ctx, grantRole, cfg.Auth.AdminUsername, m.Name, role); err != nil {
				log.Fatalf("Failed to grant admin role %s on %s: %v", role, m.Name, err)
			}
		}
		log.Printf("Granted %s access to manuscript: %s (admin/author/editor/pointer)", cfg.Auth.AdminUsername, m.Name)
	}
}
