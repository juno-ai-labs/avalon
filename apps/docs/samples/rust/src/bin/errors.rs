// docs:start
use rally::types::CreateResponseRequest;
// docs:end

#[tokio::main]
async fn main() -> Result<(), rally::Error> {
    // docs:start
    let client = rally::Client::from_env()?;

    let request = CreateResponseRequest::new("", "Hello");
    if let Err(error) = client.responses().create(&request).await {
        // 400 invalid_field model
        println!(
            "{} {} {}",
            error.status().unwrap_or_default(),
            error.code().unwrap_or_default(),
            error.param().unwrap_or_default()
        );
    }
    // docs:end
    Ok(())
}
