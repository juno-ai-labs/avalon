// docs:start
use std::time::Duration;

use rally::RequestOptions;
use rally::types::CreateResponseRequest;
// docs:end

#[tokio::main]
async fn main() -> Result<(), rally::Error> {
    // docs:start
    let client = rally::Client::builder()
        .max_retries(2)
        .retry_delay(Duration::from_millis(500), Duration::from_secs(8))
        .timeout(Duration::from_secs(30))
        .build()?;

    // Change any option for some calls. Both clients share connections.
    let patient = client.with_options(RequestOptions::new().timeout(Duration::from_secs(120)));
    let request = CreateResponseRequest::new("deepseek/deepseek-v4.1-flash-1214", "Say hello.");
    let response = patient.responses().create(&request).await?;
    println!("{}", response.output_text());
    // docs:end
    Ok(())
}
