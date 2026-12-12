"""A small, dependency-free JSON Schema validator used by the tool gateway.

It covers the subset of Draft 2020-12 used by PlastiCraft's tool and contract schemas
(type, properties, required, additionalProperties, items, enum, const, numeric and string
bounds, pattern, format=date-time, local $ref, anyOf/oneOf/allOf). The contract checks in
``contracts/verify.py`` cross-check this validator against the reference ``jsonschema``
library so the two cannot silently drift apart.
"""

from __future__ import annotations

import re
from typing import Any, Iterator

from .util import TimestampError, parse_ts

_TYPES = {
    "object": dict,
    "array": list,
    "string": str,
    "boolean": bool,
    "null": type(None),
}


class SchemaError(ValueError):
    def __init__(self, errors: list[str]):
        super().__init__("; ".join(errors[:5]) + (" ..." if len(errors) > 5 else ""))
        self.errors = errors


def _is_type(value: Any, t: str) -> bool:
    if t == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if t == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    py = _TYPES.get(t)
    if py is None:
        return True
    if t in ("object", "array", "string", "null"):
        return isinstance(value, py)
    return isinstance(value, py)


def _resolve(root: dict, ref: str) -> dict:
    if not ref.startswith("#/"):
        raise SchemaError([f"unsupported $ref {ref!r}"])
    node: Any = root
    for part in ref[2:].split("/"):
        node = node[part.replace("~1", "/").replace("~0", "~")]
    return node


def iter_errors(value: Any, schema: dict, root: dict | None = None,
                path: str = "$") -> Iterator[str]:
    root = root if root is not None else schema
    if schema is True or schema == {}:
        return
    if schema is False:
        yield f"{path}: not allowed"
        return
    if "$ref" in schema:
        yield from iter_errors(value, _resolve(root, schema["$ref"]), root, path)
        others = {k: v for k, v in schema.items() if k not in ("$ref", "$defs", "$schema", "$id")}
        if not others:
            return
        schema = others

    if "type" in schema:
        types = schema["type"] if isinstance(schema["type"], list) else [schema["type"]]
        if not any(_is_type(value, t) for t in types):
            yield f"{path}: expected {'/'.join(types)}, got {type(value).__name__}"
            return
    if "const" in schema and value != schema["const"]:
        yield f"{path}: must equal {schema['const']!r}"
    if "enum" in schema and value not in schema["enum"]:
        yield f"{path}: {value!r} not in {schema['enum']!r}"

    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if "minimum" in schema and value < schema["minimum"]:
            yield f"{path}: {value} < minimum {schema['minimum']}"
        if "maximum" in schema and value > schema["maximum"]:
            yield f"{path}: {value} > maximum {schema['maximum']}"
        if "exclusiveMinimum" in schema and value <= schema["exclusiveMinimum"]:
            yield f"{path}: {value} <= exclusiveMinimum {schema['exclusiveMinimum']}"
        if "exclusiveMaximum" in schema and value >= schema["exclusiveMaximum"]:
            yield f"{path}: {value} >= exclusiveMaximum {schema['exclusiveMaximum']}"

    if isinstance(value, str):
        if "minLength" in schema and len(value) < schema["minLength"]:
            yield f"{path}: shorter than {schema['minLength']}"
        if "maxLength" in schema and len(value) > schema["maxLength"]:
            yield f"{path}: longer than {schema['maxLength']}"
        if "pattern" in schema and not re.search(schema["pattern"], value):
            yield f"{path}: {value!r} does not match {schema['pattern']!r}"
        if schema.get("format") == "date-time":
            try:
                parse_ts(value)
            except TimestampError as exc:
                yield f"{path}: {exc}"

    if isinstance(value, list):
        if "minItems" in schema and len(value) < schema["minItems"]:
            yield f"{path}: fewer than {schema['minItems']} items"
        if "maxItems" in schema and len(value) > schema["maxItems"]:
            yield f"{path}: more than {schema['maxItems']} items"
        if schema.get("uniqueItems"):
            seen = []
            for item in value:
                if item in seen:
                    yield f"{path}: duplicate item {item!r}"
                    break
                seen.append(item)
        if "items" in schema and isinstance(schema["items"], dict):
            for i, item in enumerate(value):
                yield from iter_errors(item, schema["items"], root, f"{path}[{i}]")

    if isinstance(value, dict):
        props = schema.get("properties", {})
        for req in schema.get("required", []):
            if req not in value:
                yield f"{path}: missing required property {req!r}"
        for key, sub in props.items():
            if key in value:
                yield from iter_errors(value[key], sub, root, f"{path}.{key}")
        extra = schema.get("additionalProperties", True)
        if extra is not True:
            for key in value:
                if key in props:
                    continue
                if extra is False:
                    yield f"{path}: unexpected property {key!r}"
                elif isinstance(extra, dict):
                    yield from iter_errors(value[key], extra, root, f"{path}.{key}")
        if "minProperties" in schema and len(value) < schema["minProperties"]:
            yield f"{path}: fewer than {schema['minProperties']} properties"

    for key in ("allOf",):
        for sub in schema.get(key, []):
            yield from iter_errors(value, sub, root, path)
    if "anyOf" in schema:
        if not any(not list(iter_errors(value, sub, root, path)) for sub in schema["anyOf"]):
            yield f"{path}: does not match any allowed schema"
    if "oneOf" in schema:
        matches = sum(1 for sub in schema["oneOf"] if not list(iter_errors(value, sub, root, path)))
        if matches != 1:
            yield f"{path}: must match exactly one schema (matched {matches})"


def validate(value: Any, schema: dict) -> None:
    errors = list(iter_errors(value, schema))
    if errors:
        raise SchemaError(errors)


def is_valid(value: Any, schema: dict) -> bool:
    return not list(iter_errors(value, schema))


# Common fragments reused by tool schemas -------------------------------------------------

REF = {"type": "string", "minLength": 3, "maxLength": 120, "pattern": r"^[A-Z0-9][A-Za-z0-9._:#=\-/]*$"}
REF_LIST = {"type": "array", "items": REF, "minItems": 1, "maxItems": 24, "uniqueItems": True}
TS = {"type": "string", "format": "date-time"}


def obj(properties: dict, required: list[str] | None = None, *, extra: bool = False) -> dict:
    return {
        "type": "object",
        "properties": properties,
        "required": required or [],
        "additionalProperties": extra,
    }
