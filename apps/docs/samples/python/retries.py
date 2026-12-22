from rally import Rally

client = Rally(
    max_retries=2,
    retry_delay=(0.5, 8.0),  # seconds: first ceiling, highest ceiling
    timeout=30.0,
)

# Change any option for some calls. Both clients share connections.
patient = client.with_options(timeout=120.0)
response = patient.responses.create(model="deepseek/deepseek-v4.1-flash-1214", input="Say hello.")
print(response.output_text)
