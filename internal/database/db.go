package database

import (
	"context"
	"fmt"
	"net"
	"net/url"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/slackwing/manuscript-studio/internal/config"
)

// Querier is what store methods run their statements on: the connection
// pool, or one transaction (InTx). A store method that opens its own
// transaction (Begin) nests as a savepoint when it already runs in one.
type Querier interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Begin(ctx context.Context) (pgx.Tx, error)
}

// DB is the store. Pool is the pool for the server's DB, or a transaction
// for the DB InTx hands to its function.
type DB struct {
	Pool Querier
}

func (db *DB) Close() {
	if p, ok := db.Pool.(*pgxpool.Pool); ok {
		p.Close()
	}
}

// InTx runs fn against a DB whose every statement belongs to one
// transaction: committed when fn returns nil, rolled back otherwise. A
// multi-step write (create + tag, save + sync, row + grants) goes through
// here so a failure halfway leaves nothing behind (CLAUDE.md principle 6).
func (db *DB) InTx(ctx context.Context, fn func(tx *DB) error) error {
	tx, err := db.Pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin: %w", err)
	}
	defer tx.Rollback(ctx) // no-op after Commit
	if err := fn(&DB{Pool: tx}); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit: %w", err)
	}
	return nil
}

func Connect(ctx context.Context, cfg config.DatabaseConfig) (*pgxpool.Pool, error) {
	// Built via net/url so credentials with reserved characters (@ / # ? %)
	// are escaped instead of silently re-shaping the DSN.
	dbURL := (&url.URL{
		Scheme: "postgres",
		User:   url.UserPassword(cfg.User, cfg.Password),
		Host:   net.JoinHostPort(cfg.Host, strconv.Itoa(cfg.Port)),
		Path:   "/" + cfg.Name,
	}).String()

	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		return nil, fmt.Errorf("unable to create connection pool: %w", err)
	}

	if err := pool.Ping(ctx); err != nil {
		return nil, fmt.Errorf("unable to connect to database: %w", err)
	}

	return pool, nil
}
