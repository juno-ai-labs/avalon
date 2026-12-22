from rally import Rally, RallyError

client = Rally()

try:
    client.responses.create(model="", input="Hello")
except RallyError as error:
    print(error.status, error.code, error.param)  # 400 invalid_field model
