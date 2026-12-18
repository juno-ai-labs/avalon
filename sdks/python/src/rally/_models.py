"""The base of every response object.

A model is built from the JSON Rally sent and keeps all of it: the fields a
class declares are typed attributes, and a field it does not declare is still
readable as an attribute and is kept by :meth:`RallyModel.to_dict`, because
Rally and the upstream add fields over time. Nothing is validated; the
server is the source of truth for its own shapes.
"""

from __future__ import annotations

import copy
import types
from collections.abc import Callable, Mapping
from typing import TYPE_CHECKING, Any, ClassVar, Literal, Union, get_args, get_origin, get_type_hints

__all__ = ["RallyModel"]

_Convert = Callable[[Any], Any]


class RallyModel:
    """A JSON object from Rally with typed attributes for its known fields."""

    _data: dict[str, Any]
    _fields: ClassVar[dict[str, _Convert | None] | None] = None

    def __init__(self, data: Mapping[str, Any]) -> None:
        raw = dict(data)
        self.__dict__["_data"] = raw
        for name, convert in _fields_of(type(self)).items():
            value = raw.get(name)
            self.__dict__[name] = value if value is None or convert is None else convert(value)

    if not TYPE_CHECKING:

        def __getattr__(self, name: str) -> Any:
            # Only reached when an attribute is not declared: a field this
            # version of the client does not know yet.
            data = self.__dict__.get("_data")
            if data is not None and name in data:
                return data[name]
            raise AttributeError(f"{type(self).__name__!r} object has no attribute {name!r}")

    def to_dict(self) -> dict[str, Any]:
        """The object exactly as Rally sent it, unknown fields included."""
        return copy.deepcopy(self._data)

    def __repr__(self) -> str:
        return f"{type(self).__name__}({self._data!r})"

    def __eq__(self, other: object) -> bool:
        return type(other) is type(self) and isinstance(other, RallyModel) and other._data == self._data

    __hash__ = None  # type: ignore[assignment]


def _fields_of(cls: type[RallyModel]) -> dict[str, _Convert | None]:
    fields = cls.__dict__.get("_fields")
    if fields is None:
        hints = get_type_hints(cls)
        fields = {
            name: _converter(hint)
            for name, hint in hints.items()
            if not name.startswith("_") and get_origin(hint) is not ClassVar
        }
        cls._fields = fields
    return fields


def _is_model(value: object) -> bool:
    return isinstance(value, type) and issubclass(value, RallyModel)


def _converter(hint: object) -> _Convert | None:
    """How to build a field's value from JSON, or None when it is used as sent."""
    if _is_model(hint):
        return model_converter([hint])  # type: ignore[list-item]
    origin = get_origin(hint)
    if origin is Union or origin is types.UnionType:
        members = [member for member in get_args(hint) if member is not type(None)]
        models: list[type[RallyModel]] = [member for member in members if _is_model(member)]
        listed = next((member for member in members if get_origin(member) is list), None)
        from_mapping = model_converter(models) if models else None
        from_list = _converter(listed) if listed is not None else None
        if from_mapping is None and from_list is None:
            return None

        def convert_union(value: Any) -> Any:
            if from_mapping is not None and isinstance(value, Mapping):
                return from_mapping(value)
            if from_list is not None and isinstance(value, list):
                return from_list(value)
            return value

        return convert_union
    if origin is list:
        convert_item = _converter(get_args(hint)[0])
        if convert_item is None:
            return None
        return lambda value: [convert_item(item) for item in value] if isinstance(value, list) else value
    if origin is dict:
        convert_value = _converter(get_args(hint)[1])
        if convert_value is None:
            return None
        return lambda value: (
            {key: convert_value(item) for key, item in value.items()} if isinstance(value, Mapping) else value
        )
    return None


def model_converter(models: list[type[RallyModel]]) -> _Convert:
    """Builds the model a JSON object's ``type`` names; an unnamed type gets the union's open member."""
    if len(models) == 1:
        only = models[0]
        return lambda value: only(value) if isinstance(value, Mapping) else value
    by_type: dict[object, type[RallyModel]] = {}
    fallback: type[RallyModel] | None = None
    for model in models:
        declared = get_type_hints(model).get("type")
        if get_origin(declared) is Literal:
            for name in get_args(declared):
                by_type[name] = model
        else:
            fallback = model

    def convert(value: Any) -> Any:
        if not isinstance(value, Mapping):
            return value
        kind = value.get("type")
        # A Responses item with a role and no type is a message.
        if kind is None and "role" in value:
            kind = "message"
        model = by_type.get(kind, fallback)
        return model(value) if model is not None else dict(value)

    return convert
