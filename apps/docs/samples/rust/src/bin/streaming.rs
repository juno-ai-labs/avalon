// docs:start
use futures_util::StreamExt;
use rally::types::{CreateResponseRequest, ResponseStreamEvent};
// docs:end

#[tokio::main]
async fn main() -> Result<(), rally::Error> {
    // docs:start
    let client = rally::Client::from_env()?;

    let request =
        CreateResponseRequest::new("deepseek/deepseek-v4.1-flash-1214", "Write a haiku about Postgres.");
    let mut stream = client.responses().create_stream(&request).await?;

    while let Some(event) = stream.next().await {
        match event? {
            ResponseStreamEvent::OutputTextDelta(delta) => print!("{}", delta.delta),
            ResponseStreamEvent::Completed(done) => {
                println!("\ncost: {:?}", done.response.usage.map(|usage| usage.cost));
            }
            _ => {}
        }
    }
    // docs:end
    Ok(())
}
