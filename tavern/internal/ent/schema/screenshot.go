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

// Screenshot holds the schema definition for the Screenshot entity.
type Screenshot struct {
	ent.Schema
}

// Fields of the Screenshot.
func (Screenshot) Fields() []ent.Field {
	return []ent.Field{
		field.String("name").
			NotEmpty().
			Annotations(
				entgql.OrderField("NAME"),
			).
			Comment("Name of the screenshot file (e.g. screenshot_<hostname>_<timestamp>_<monitor>.png)."),
		field.Uint64("size").
			Default(0).
			Min(0).
			Annotations(
				entgql.Type("Uint64"),
				entgql.OrderField("SIZE"),
			).
			Comment("The size of the screenshot in bytes"),
		field.String("hash").
			Optional().
			MaxLen(100).
			Comment("A SHA1 digest of the file content"),
		field.String("storage_key").
			NotEmpty().Unique().MaxLen(255).
			DefaultFunc(func() string { return filestorage.NewKey(filestorage.PrefixScreenshots) }).
			Annotations(entgql.Skip()).
			Comment("Unique object key pointing to the screenshot content in external file storage."),
		field.Bytes("thumbnail").
			Optional().
			SchemaType(map[string]string{
				dialect.MySQL: "MEDIUMBLOB", // Override MySQL, improve length maximum
			}).
			Annotations(
				entgql.Skip(), // Don't return thumbnail in GraphQL
			).
			Comment("A low resolution, downscaled version of the screenshot content, used for thumbnail previews"),
	}
}

// Edges of the Screenshot.
func (Screenshot) Edges() []ent.Edge {
	return []ent.Edge{
		edge.To("host", Host.Type).
			Required().
			Unique().
			Annotations(
				entsql.OnDelete(entsql.Cascade),
			).
			Comment("Host the screenshot was taken on."),
		edge.From("task", Task.Type).
			Unique().
			Ref("screenshots").
			Annotations(
				entsql.OnDelete(entsql.Cascade),
			).
			Comment("Task that reported this screenshot."),
		edge.From("shell_task", ShellTask.Type).
			Unique().
			Ref("screenshots").
			Annotations(
				entsql.OnDelete(entsql.Cascade),
			).
			Comment("Shell Task that reported this screenshot."),
	}
}

// Annotations describes additional information for the ent.
func (Screenshot) Annotations() []schema.Annotation {
	return []schema.Annotation{
		entgql.RelayConnection(),
		entgql.MultiOrder(),
		entsql.Annotation{
			Collation: "utf8mb4_general_ci",
		},
	}
}

// Mixin defines common shared properties for the ent.
func (Screenshot) Mixin() []ent.Mixin {
	return []ent.Mixin{
		MixinHistory{}, // created_at, last_modified_at
	}
}
