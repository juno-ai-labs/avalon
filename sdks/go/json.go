package rally

import (
	"encoding"
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"sync"
)

// Ptr returns a pointer to v, for the optional fields that tell zero from
// unset, such as Temperature: rally.Ptr(0.2).
func Ptr[T any](v T) *T { return &v }

// wireMarshaler is a type that holds a [Secret], directly or in a field.
// Its MarshalJSON writes every secret as "[redacted]"; marshalJSON(true)
// writes their values, and only a request to Rally is encoded that way.
type wireMarshaler interface {
	marshalJSON(reveal bool) ([]byte, error)
}

// encodeRequest is a request body as Rally receives it: secrets written
// with their values.
func encodeRequest(v any) ([]byte, error) { return encode(v, true) }

// encode writes v as JSON, revealing the secrets it holds when reveal is
// set. A Secret is held by a [Tool], and so by the lists, participants and
// agents that hold tools, and by any slice, array, map, pointer or
// interface that holds one of those, such as an Extra value.
func encode(v any, reveal bool) ([]byte, error) {
	if !reveal {
		return json.Marshal(v)
	}
	r := revealer{onStack: map[any]bool{}}
	return r.encode(reflect.ValueOf(v))
}

var (
	wireMarshalerType = reflect.TypeFor[wireMarshaler]()
	jsonMarshalerType = reflect.TypeFor[json.Marshaler]()
	textMarshalerType = reflect.TypeFor[encoding.TextMarshaler]()
	rawMessageType    = reflect.TypeFor[json.RawMessage]()
)

// revealer writes a value as json.Marshal would, except that each
// [wireMarshaler] it reaches writes its secrets' values. onStack holds the
// pointers, maps and slices being written, so a value that holds itself is
// an error, as it is for json.Marshal, rather than an endless walk.
type revealer struct {
	onStack map[any]bool
}

// cycleKey identifies a pointer, map or slice as encoding/json does.
type cycleKey struct {
	ptr uintptr
	len int
	typ reflect.Type
}

func (r revealer) encode(v reflect.Value) ([]byte, error) {
	if !v.IsValid() {
		return []byte("null"), nil
	}
	t := v.Type()
	switch v.Kind() {
	case reflect.Pointer, reflect.Interface, reflect.Map, reflect.Slice:
		if v.IsNil() {
			return []byte("null"), nil
		}
	}
	switch {
	case t.Implements(wireMarshalerType):
		return v.Interface().(wireMarshaler).marshalJSON(true)
	case t.Implements(jsonMarshalerType), t.Implements(textMarshalerType), !mayHoldSecret(t, map[reflect.Type]bool{}):
		return json.Marshal(v.Interface())
	}
	switch v.Kind() {
	case reflect.Interface:
		return r.encode(v.Elem())
	case reflect.Pointer, reflect.Map, reflect.Slice:
		key := cycleKey{ptr: v.Pointer(), typ: t}
		if v.Kind() == reflect.Slice {
			key.len = v.Len()
		}
		if r.onStack[key] {
			return nil, &json.UnsupportedValueError{Value: v, Str: "encountered a cycle via " + t.String()}
		}
		r.onStack[key] = true
		defer delete(r.onStack, key)
	}
	switch v.Kind() {
	case reflect.Pointer:
		return r.encode(v.Elem())
	case reflect.Slice, reflect.Array:
		list := make([]json.RawMessage, v.Len())
		for i := range list {
			data, err := r.encode(v.Index(i))
			if err != nil {
				return nil, err
			}
			list[i] = data
		}
		return json.Marshal(list)
	case reflect.Map:
		// The same key type keeps json.Marshal's rules for writing keys.
		out := reflect.MakeMapWithSize(reflect.MapOf(t.Key(), rawMessageType), v.Len())
		for iter := v.MapRange(); iter.Next(); {
			data, err := r.encode(iter.Value())
			if err != nil {
				return nil, err
			}
			out.SetMapIndex(iter.Key(), reflect.ValueOf(json.RawMessage(data)))
		}
		return json.Marshal(out.Interface())
	}
	// A struct of the caller's own: json.Marshal would write each secret
	// in it as "[redacted]", and Rally would store that as the token.
	if holdsSecret(v, map[any]bool{}) {
		return nil, fmt.Errorf("rally: a request body holds a rally.Secret inside a %s, which the SDK cannot send with its value; put the value in a rally type, a slice or a map instead", t)
	}
	return json.Marshal(v.Interface())
}

// mayHoldSecret reports whether a value of type t can reach a
// [wireMarshaler] through its exported fields, elements or an interface.
func mayHoldSecret(t reflect.Type, seen map[reflect.Type]bool) bool {
	if seen[t] {
		return false
	}
	seen[t] = true
	if t.Implements(wireMarshalerType) {
		return true
	}
	switch t.Kind() {
	case reflect.Interface:
		return true
	case reflect.Pointer, reflect.Slice, reflect.Array, reflect.Map:
		return mayHoldSecret(t.Elem(), seen)
	case reflect.Struct:
		for i := range t.NumField() {
			if field := t.Field(i); (field.IsExported() || field.Anonymous) && mayHoldSecret(field.Type, seen) {
				return true
			}
		}
	}
	return false
}

// holdsSecret reports whether v reaches a [wireMarshaler] that json.Marshal
// would write, through exported fields, elements or interfaces.
func holdsSecret(v reflect.Value, onStack map[any]bool) bool {
	if !v.IsValid() {
		return false
	}
	switch v.Kind() {
	case reflect.Pointer, reflect.Interface, reflect.Map, reflect.Slice:
		if v.IsNil() {
			return false
		}
	}
	if v.Type().Implements(wireMarshalerType) {
		return true
	}
	switch v.Kind() {
	case reflect.Pointer, reflect.Map, reflect.Slice:
		key := cycleKey{ptr: v.Pointer(), typ: v.Type()}
		if v.Kind() == reflect.Slice {
			key.len = v.Len()
		}
		if onStack[key] {
			return false
		}
		onStack[key] = true
		defer delete(onStack, key)
	}
	switch v.Kind() {
	case reflect.Pointer, reflect.Interface:
		return holdsSecret(v.Elem(), onStack)
	case reflect.Slice, reflect.Array:
		for i := range v.Len() {
			if holdsSecret(v.Index(i), onStack) {
				return true
			}
		}
	case reflect.Map:
		for iter := v.MapRange(); iter.Next(); {
			if holdsSecret(iter.Value(), onStack) {
				return true
			}
		}
	case reflect.Struct:
		for i := range v.NumField() {
			if field := v.Type().Field(i); (field.IsExported() || field.Anonymous) && holdsSecret(v.Field(i), onStack) {
				return true
			}
		}
	}
	return false
}

// secretField is a field of a [wireMarshaler] that holds a secret. present
// says whether the field's own JSON tag would send it.
type secretField struct {
	name    string
	value   any
	present bool
}

// marshalWithExtra writes v, a struct with no MarshalJSON of its own, then
// sets each of extra's fields over it. Extra wins, so it can send any field
// in any shape the typed fields cannot.
func marshalWithExtra(v any, extra map[string]any) ([]byte, error) {
	return marshalFields(v, extra, false)
}

// marshalFields is marshalWithExtra for a type that holds secrets. v's own
// encoding writes them as "[redacted]"; with reveal, each present secret
// field is written again with its value, beneath extra, and a value in
// extra that holds a secret is revealed too.
func marshalFields(v any, extra map[string]any, reveal bool, secrets ...secretField) ([]byte, error) {
	data, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	present := secrets[:0:0]
	for _, field := range secrets {
		if reveal && field.present {
			present = append(present, field)
		}
	}
	if len(extra) == 0 && len(present) == 0 {
		return data, nil
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return nil, err
	}
	for _, field := range present {
		raw, err := encode(field.value, true)
		if err != nil {
			return nil, err
		}
		fields[field.name] = raw
	}
	for name, value := range extra {
		raw, err := encode(value, reveal)
		if err != nil {
			return nil, err
		}
		fields[name] = raw
	}
	return json.Marshal(fields)
}

// unmarshalWithExtra reads data into v, a pointer to a struct with no
// UnmarshalJSON of its own, and returns the fields v's type does not name,
// each as its json.RawMessage, or nil when there are none.
func unmarshalWithExtra(data []byte, v any) (map[string]any, error) {
	if err := json.Unmarshal(data, v); err != nil {
		return nil, err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return nil, err
	}
	known := jsonNames(reflect.TypeOf(v).Elem())
	var extra map[string]any
	for name, value := range fields {
		if known[name] {
			continue
		}
		if extra == nil {
			extra = map[string]any{}
		}
		extra[name] = value
	}
	return extra, nil
}

var jsonNameCache sync.Map

// jsonNames is the set of JSON field names a struct type declares.
func jsonNames(t reflect.Type) map[string]bool {
	if cached, ok := jsonNameCache.Load(t); ok {
		return cached.(map[string]bool)
	}
	names := map[string]bool{}
	for i := range t.NumField() {
		field := t.Field(i)
		tag := field.Tag.Get("json")
		name, _, _ := strings.Cut(tag, ",")
		if field.Anonymous && name == "" && field.Type.Kind() == reflect.Struct {
			for embedded := range jsonNames(field.Type) {
				names[embedded] = true
			}
			continue
		}
		if tag == "-" || !field.IsExported() {
			continue
		}
		if name == "" {
			name = field.Name
		}
		names[name] = true
	}
	jsonNameCache.Store(t, names)
	return names
}

// rawCopy keeps the bytes a decoder hands in, which it may reuse.
func rawCopy(data []byte) json.RawMessage { return append(json.RawMessage(nil), data...) }
