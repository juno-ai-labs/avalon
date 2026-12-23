from rally import BadRequestError, Rally

client = Rally()

try:
    client.responses.create(model="", input="Hello")
except BadRequestError as error:
    print(error.status, error.code, error.param)  # 400 invalid_field model
