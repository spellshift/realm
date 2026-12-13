package schema

import (
	"entgo.io/contrib/entgql"
	"entgo.io/ent"
	"entgo.io/ent/dialect"
	"entgo.io/ent/dialect/entsql"
	"entgo.io/ent/schema"
	"entgo.io/ent/schema/edge"
	"entgo.io/ent/schema/field"
	"realm.pub/tavern/internal/filestorage"
)

// HostFile holds the schema definition for the HostFile entity.
type HostFile struct {
	ent.Schema
}

// Fields of the HostFile.
func (HostFile) Fields() []ent.Field {
	return []ent.Field{
		field.String("path").
			NotEmpty().
			Annotations(
				entgql.OrderField("NAME"),
			).
			Comment("Path to the file on the host system."),
		field.String("owner").
			Optional().
			Comment("User who owns the file on the host system."),
		field.String("group").
			Optional().
			Comment("Group who owns the file on the host system."),
		field.String("permissions").
			Optional().
			Comment("Permissions for the file on the host system."),
		field.Uint64("size").
			Default(0).
			Min(0).
			Annotations(
				entgql.Type("Uint64"),
				entgql.OrderField("SIZE"),
			).
			Comment("The size of the file in bytes"),
		field.String("hash").
			Optional().
			MaxLen(100).
			Comment("A SHA1 digest of the file content"),
		field.String("storage_key").
			NotEmpty().Unique().MaxLen(255).
			DefaultFunc(func() string { return filestorage.NewKey(filestorage.PrefixHostFiles) }).
			Annotations(entgql.Skip()).
			Comment("Unique object key pointing to the file content in external file storage."),
		field.Enum("preview_type").
			Values("TEXT", "NONE").
			Default("NONE").
			Comment("The type of preview available for the file"),
		field.Bytes("preview").
			Optional().
			SchemaType(map[string]string{
				dialect.MySQL: "LONGBLOB", // Override MySQL, improve length maximum
			}).
			Annotations(
				entgql.Type("String"),
			).
			Comment("A preview of the file content (max 100kb)"),
	}
}

// Edges of the ent.
func (HostFile) Edges() []ent.Edge {
	return []ent.Edge{
		edge.To("host", Host.Type).
			Required().
			Unique().
			Annotations(
				entsql.OnDelete(entsql.Cascade),
			).
			Comment("Host the file was reported on."),
		edge.From("task", Task.Type).
			Unique().
			Ref("reported_files").
			Annotations(
				entsql.OnDelete(entsql.Cascade),
			).
			Comment("Task that reported this file."),
		edge.From("shell_task", ShellTask.Type).
			Unique().
			Ref("reported_files").
			Annotations(
				entsql.OnDelete(entsql.Cascade),
			).
			Comment("Shell Task that reported this file."),
	}
}

// Annotations describes additional information for the ent.
func (HostFile) Annotations() []schema.Annotation {
	return []schema.Annotation{
		entgql.RelayConnection(),
		entgql.MultiOrder(),
		entsql.Annotation{
			Collation: "utf8mb4_general_ci",
		},
	}
}

// Mixin defines common shared properties for the ent.
func (HostFile) Mixin() []ent.Mixin {
	return []ent.Mixin{
		MixinHistory{}, // created_at, last_modified_at
	}
}
